'use strict';

const { ObjectId } = require('mongodb');
const STORE_ID = 'house-of-garg';
const normalizeId = (id) => typeof id === 'string' && /^\d+$/.test(id) ? Number(id) : id;
const normalizeCustomerId = (id) => typeof id === 'string' && ObjectId.isValid(id) ? new ObjectId(id) : id;

function withoutMongoId(document) {
  if (!document) return document;
  const { _id, ...value } = document;
  return value;
}

function withoutCustomerCredentials(document) {
  if (!document) return document;
  const { _id, passwordHash, ...customer } = document;
  return customer;
}

function createMongoStore(database) {
  const costumes = database.collection('costumes');
  const bookings = database.collection('bookings');
  const customers = database.collection('customers');
  const metadata = database.collection('app_metadata');
  const sizeProfiles = database.collection('customer_size_profiles');
  const bulkEnquiries = database.collection('bulk_enquiries');

  async function withInventoryTransaction(work) {
    const client = database.client;
    if (!client || typeof client.startSession !== 'function') {
      throw new Error('MongoDB transactions are required for inventory-safe booking changes.');
    }
    const session = client.startSession();
    try {
      let result;
      await session.withTransaction(async () => {
        result = await work(session);
      });
      return result;
    } finally {
      await session.endSession();
    }
  }

  async function incrementInventoryRevision(dressId, session) {
    const result = await costumes.updateOne(
      { id: dressId },
      { $inc: { inventoryRevision: 1 } },
      { session },
    );
    return result.matchedCount > 0;
  }

  return {
    async initialize() {
      await Promise.all([
        costumes.createIndex({ id: 1 }, { unique: true }),
        bookings.createIndex({ id: 1 }, { unique: true }),
        customers.createIndex({ email: 1 }, { unique: true, sparse: true }),
        sizeProfiles.createIndex({ customerId: 1, id: 1 }, { unique: true }),
        bulkEnquiries.createIndex({ id: 1 }, { unique: true }),
      ]);
    },

    async getDashboard() {
      const state = await metadata.findOne({ _id: STORE_ID });
      if (!state?.initialized) return { initialized: false, dresses: [], bookings: [], users: [] };
      const [dresses, bookingRecords, users] = await Promise.all([
        costumes.find({}).sort({ id: 1 }).toArray(),
        bookings.find({}).sort({ createdAt: -1 }).toArray(),
        customers.find({}).sort({ joined: -1 }).toArray(),
      ]);
      return {
        initialized: true,
        dresses: dresses.map(withoutMongoId),
        bookings: bookingRecords.map(withoutMongoId),
        users: users.map((user) => ({ ...withoutCustomerCredentials(user), id: String(user._id) })),
      };
    },

    async getCatalog() {
      const state = await metadata.findOne({ _id: STORE_ID });
      if (!state?.initialized) return { initialized: false, dresses: [], bookings: [] };
      const [dresses, bookingRecords] = await Promise.all([
        costumes.find({}).sort({ id: 1 }).toArray(),
        bookings.find({}, {
          projection: {
            id: 1,
            dressId: 1,
            mode: 1,
            quantity: 1,
            startDate: 1,
            endDate: 1,
            returnedAt: 1,
            returnStatus: 1,
            status: 1,
          },
        }).toArray(),
      ]);
      return {
        initialized: true,
        dresses: dresses.map(withoutMongoId),
        bookings: bookingRecords.map(withoutMongoId),
      };
    },

    async bootstrap({ dresses, bookings: bookingRecords, users }) {
      const state = await metadata.findOne({ _id: STORE_ID });
      if (state?.initialized) return false;
      await Promise.all([
        costumes.deleteMany({}),
        bookings.deleteMany({}),
        customers.deleteMany({}),
      ]);
      if (dresses.length) await costumes.insertMany(dresses, { ordered: true });
      if (bookingRecords.length) await bookings.insertMany(bookingRecords, { ordered: true });
      for (const user of users) {
        await this.upsertCustomer({ ...user, email: user.email?.trim().toLowerCase() });
      }
      await metadata.updateOne({ _id: STORE_ID }, { $set: { initialized: true, initializedAt: new Date() } }, { upsert: true });
      return true;
    },

    async saveCostume(costume) {
      const { id, ...fields } = costume;
      await costumes.updateOne({ id }, { $set: fields, $setOnInsert: { id } }, { upsert: true });
      return withoutMongoId(await costumes.findOne({ id }));
    },

    async deleteCostume(id) {
      const result = await costumes.deleteOne({ id });
      return result.deletedCount > 0;
    },

    async saveBooking(booking) {
      const { id: storedId, ...fields } = booking;
      const id = normalizeId(storedId);
      await bookings.updateOne({ id }, { $set: fields, $setOnInsert: { id } }, { upsert: true });
      return withoutMongoId(await bookings.findOne({ id }));
    },

    async createBooking(booking) {
      const result = await bookings.updateOne({ id: booking.id }, { $setOnInsert: booking }, { upsert: true });
      return {
        created: result.upsertedCount > 0,
        booking: withoutMongoId(await bookings.findOne({ id: booking.id })),
      };
    },

    async reserveBooking(booking, isAvailable) {
      return withInventoryTransaction(async (session) => {
        if (!await incrementInventoryRevision(booking.dressId, session)) {
          return { created: false, available: false };
        }
        const [dress, bookingRecords] = await Promise.all([
          costumes.findOne({ id: booking.dressId }, { session }),
          bookings.find({}, { session }).toArray(),
        ]);
        if (!dress || !isAvailable(dress, bookingRecords)) {
          return { created: false, available: false };
        }
        const currentBooking = { ...booking, dressName: dress.name };
        await bookings.insertOne(currentBooking, { session });
        const email = currentBooking.customerEmail?.trim().toLowerCase();
        const filter = email ? { email } : { phone: currentBooking.customerPhone };
        const { customerName, customerPhone, customerAddress } = currentBooking;
        await customers.updateOne(filter, {
          $set: {
            name: customerName,
            phone: customerPhone,
            address: customerAddress,
            ...(email ? { email } : {}),
          },
          $setOnInsert: { joined: currentBooking.createdAt, status: 'Active' },
          $inc: { orders: 1 },
        }, { upsert: true, session });
        const customer = await customers.findOne(filter, { session });
        return {
          created: true,
          available: true,
          booking: currentBooking,
          customer: withoutMongoId(customer),
        };
      });
    },

    async updateBookingWithInventory(id, updateBooking) {
      return withInventoryTransaction(async (session) => {
        const bookingId = normalizeId(id);
        const booking = await bookings.findOne({ id: bookingId }, { session });
        if (!booking) return { updated: false, notFound: true };
        if (!await incrementInventoryRevision(booking.dressId, session)) {
          return { updated: false, notFound: true };
        }
        const [dress, bookingRecords] = await Promise.all([
          costumes.findOne({ id: booking.dressId }, { session }),
          bookings.find({}, { session }).toArray(),
        ]);
        const result = await updateBooking(withoutMongoId(booking), dress, bookingRecords);
        if (!result) return { updated: false, conflict: true };
        const updated = result.booking || result;
        const { id: ignoredId, _id, ...fields } = updated;
        if (result.costume) {
          const { id: ignoredCostumeId, _id: ignoredMongoId, ...costumeFields } = result.costume;
          await costumes.updateOne({ id: dress.id }, { $set: costumeFields }, { session });
        }
        await bookings.updateOne({ id: bookingId }, { $set: fields }, { session });
        return { updated: true, booking: withoutMongoId(await bookings.findOne({ id: bookingId }, { session })) };
      });
    },

    async getCustomerSizeProfile(customerId, id) {
      const profile = withoutMongoId(await sizeProfiles.findOne({
        id: String(id),
        customerId: normalizeCustomerId(customerId),
      }));
      if (!profile) return null;
      const { customerId: ignoredOwnerId, ...safeProfile } = profile;
      return safeProfile;
    },

    async getCustomerSizeProfiles(customerId) {
      const ownerId = normalizeCustomerId(customerId);
      return (await sizeProfiles.find({ customerId: ownerId }).sort({ createdAt: 1 }).toArray())
        .map(withoutMongoId)
        .map(({ customerId: ignoredOwnerId, ...profile }) => profile);
    },

    async saveCustomerSizeProfile(customerId, profile) {
      const ownerId = normalizeCustomerId(customerId);
      const { id, ...fields } = profile;
      await sizeProfiles.updateOne(
        { id, customerId: ownerId },
        { $set: fields, $setOnInsert: { id, customerId: ownerId } },
        { upsert: true },
      );
      const saved = withoutMongoId(await sizeProfiles.findOne({ id, customerId: ownerId }));
      if (!saved) return null;
      const { customerId: ignoredOwnerId, ...safeProfile } = saved;
      return safeProfile;
    },

    async updateCustomerSizeProfile(customerId, profile) {
      const ownerId = normalizeCustomerId(customerId);
      const { id, ...fields } = profile;
      const result = await sizeProfiles.updateOne(
        { id: String(id), customerId: ownerId },
        { $set: fields },
      );
      if (!result.matchedCount) return null;
      return this.getCustomerSizeProfile(customerId, id);
    },

    async deleteCustomerSizeProfile(customerId, id) {
      const result = await sizeProfiles.deleteOne({
        id: String(id),
        customerId: normalizeCustomerId(customerId),
      });
      return result.deletedCount > 0;
    },

    async createBulkEnquiry(enquiry) {
      await bulkEnquiries.insertOne(enquiry);
      return withoutMongoId(await bulkEnquiries.findOne({ id: enquiry.id }));
    },

    async getBulkEnquiries() {
      return (await bulkEnquiries.find({}).sort({ createdAt: -1 }).toArray()).map(withoutMongoId);
    },

    async getBulkEnquiry(id) {
      return withoutMongoId(await bulkEnquiries.findOne({ id: String(id) }));
    },

    async getPublicBulkEnquiry(id, email) {
      const enquiry = await bulkEnquiries.findOne({
        id: String(id),
        email: String(email || '').trim().toLowerCase(),
      });
      return enquiry ? {
        id: enquiry.id,
        status: enquiry.status,
        updatedAt: enquiry.updatedAt,
      } : null;
    },

    async updateBulkEnquiry(id, fields) {
      const { id: ignoredId, ...updates } = fields;
      const result = await bulkEnquiries.updateOne(
        { id: String(id) },
        { $set: updates },
      );
      return result.matchedCount
        ? withoutMongoId(await bulkEnquiries.findOne({ id: String(id) }))
        : null;
    },

    async convertBulkEnquiry(id, bookingRecords, isAvailable) {
      return withInventoryTransaction(async (session) => {
        const enquiryId = String(id);
        const enquiry = await bulkEnquiries.findOne({ id: enquiryId }, { session });
        if (!enquiry) return { converted: false, notFound: true };
        if (enquiry.status !== 'Confirmed') return { converted: false, conflict: true };
        const dressIds = [...new Set(bookingRecords.map((booking) => booking.dressId))]
          .sort((first, second) => String(first).localeCompare(String(second)));
        for (const dressId of dressIds) {
          if (!await incrementInventoryRevision(dressId, session)) {
            return { converted: false, conflict: true };
          }
        }
        const [dresses, existingBookings] = await Promise.all([
          costumes.find({ id: { $in: dressIds } }, { session }).toArray(),
          bookings.find({}, { session }).toArray(),
        ]);
        let projectedBookings = existingBookings;
        for (const booking of bookingRecords) {
          const dress = dresses.find((item) => String(item.id) === String(booking.dressId));
          if (!dress || !isAvailable(dress, projectedBookings, booking)) {
            return { converted: false, conflict: true };
          }
          projectedBookings = [...projectedBookings, booking];
        }
        if (bookingRecords.length) await bookings.insertMany(bookingRecords, { session, ordered: true });
        for (const booking of bookingRecords) {
          const email = booking.customerEmail?.trim().toLowerCase();
          const filter = email ? { email } : { phone: booking.customerPhone };
          await customers.updateOne(filter, {
            $set: {
              name: booking.customerName,
              phone: booking.customerPhone,
              address: booking.customerAddress,
              ...(email ? { email } : {}),
            },
            $setOnInsert: { joined: booking.createdAt, status: 'Active' },
            $inc: { orders: 1 },
          }, { upsert: true, session });
        }
        await bulkEnquiries.updateOne({ id: enquiryId }, {
          $set: {
            status: 'Processing',
            bookingIds: bookingRecords.map((booking) => booking.id),
            updatedAt: new Date().toISOString(),
          },
        }, { session });
        return { converted: true, bookings: bookingRecords };
      });
    },

    async getBooking(id) {
      return withoutMongoId(await bookings.findOne({ id: normalizeId(id) }));
    },

    async getCustomerByEmail(email) {
      return customers.findOne({ email: String(email || '').trim().toLowerCase() });
    },

    async getCustomerById(id) {
      return customers.findOne({ _id: normalizeCustomerId(id) });
    },

    async deleteCustomer(id) {
      const identifier = String(id || '').trim();
      const customerId = normalizeCustomerId(identifier);
      let customer = await customers.findOne({ _id: customerId });
      if (!customer && identifier.includes('@')) {
        customer = await customers.findOne({ email: identifier.toLowerCase() });
      }
      if (!customer && identifier) customer = await customers.findOne({ phone: identifier });
      if (!customer) return false;

      const bookingFilters = [];
      const emails = [...new Set([customer.email, ...(customer.previousEmails || [])]
        .map((email) => String(email || '').trim().toLowerCase())
        .filter(Boolean))];
      if (emails.length) bookingFilters.push({ customerEmail: { $in: emails } });
      if (customer.phone) bookingFilters.push({ customerPhone: customer.phone });
      if (bookingFilters.length) await bookings.deleteMany({ $or: bookingFilters });

      const result = await customers.deleteOne({ _id: customer._id });
      return result.deletedCount > 0 ? String(customer._id) : null;
    },

    async registerCustomerAccount({ name, email, passwordHash, joined }) {
      const normalizedEmail = String(email || '').trim().toLowerCase();
      const existing = await customers.findOne({ email: normalizedEmail });
      if (existing?.passwordHash) return null;

      if (existing) {
        const result = await customers.updateOne(
          { _id: existing._id, passwordHash: { $exists: false } },
          { $set: { name, passwordHash } },
        );
        if (!result.modifiedCount) return null;
        return customers.findOne({ _id: existing._id });
      }

      const customer = {
        name,
        email: normalizedEmail,
        phone: '',
        address: '',
        previousEmails: [],
        joined,
        orders: 0,
        status: 'Active',
        passwordHash,
      };
      const result = await customers.insertOne(customer);
      return customers.findOne({ _id: result.insertedId });
    },

    async updateCustomerProfile(id, { name, email, phone, address }) {
      const customer = await customers.findOne({ _id: id });
      if (!customer) return null;
      const normalizedEmail = String(email || '').trim().toLowerCase();
      const previousEmails = customer.previousEmails || [];
      const updatedPreviousEmails = normalizedEmail === customer.email
        ? previousEmails
        : [...new Set([...previousEmails, customer.email])];
      await customers.updateOne({ _id: id }, {
        $set: {
          name,
          email: normalizedEmail,
          phone,
          address,
          previousEmails: updatedPreviousEmails,
        },
      });
      return customers.findOne({ _id: id });
    },

    async upsertCustomer(customer, { incrementOrders = false } = {}) {
      const email = customer.email?.trim().toLowerCase();
      const filter = email ? { email } : { phone: customer.phone };
      const { _id, orders, joined, status, ...customerFields } = customer;
      delete customerFields.email;
      delete customerFields.passwordHash;
      const update = {
        $set: { ...customerFields, ...(email ? { email } : {}) },
        $setOnInsert: { joined, status: status || 'Active' },
      };
      if (incrementOrders) update.$inc = { orders: 1 };
      else update.$set.orders = orders ?? 0;
      await customers.updateOne(filter, update, { upsert: true });
      return withoutMongoId(await customers.findOne(filter));
    },
  };
}

module.exports = { createMongoStore };

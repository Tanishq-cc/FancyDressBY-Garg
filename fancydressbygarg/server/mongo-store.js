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

  return {
    async initialize() {
      await Promise.all([
        costumes.createIndex({ id: 1 }, { unique: true }),
        bookings.createIndex({ id: 1 }, { unique: true }),
        customers.createIndex({ email: 1 }, { unique: true, sparse: true }),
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

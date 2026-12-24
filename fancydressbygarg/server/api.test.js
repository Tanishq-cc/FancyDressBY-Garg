'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

process.env.ADMIN_EMAIL = 'admin@example.com';
process.env.ADMIN_PASSWORD = 'a-test-admin-password';

const { hashCustomerPassword } = require('./customer-auth');
const vercelHandler = require('./vercel-handler');
test('exports a Vercel function that forwards requests to the shared API server', async () => {
  let forwarded;
  const handler = vercelHandler.createVercelHandler(async () => ({
    server: {
      emit(...args) {
        forwarded = args;
        response.emit('finish');
      },
    },
  }));
  const request = {
    method: 'GET',
    url: '/api/handler?__api_path=%2Fapi%2Fauth%2Fcustomer%2Fsession&source=web',
    headers: { host: 'example.com' },
  };
  const response = new EventEmitter();
  const vercelRoute = await import('../api/handler.mjs');

  assert.equal(typeof vercelRoute.default, 'function');
  assert.deepEqual(vercelRoute.config, { api: { bodyParser: false } });
  await handler(request, response);
  assert.deepEqual(forwarded, ['request', request, response]);
  assert.equal(request.url, '/api/auth/customer/session?source=web');
});

const { createServer } = require('./index');

test('waits for persistent admin-session creation before responding to login', async (context) => {
  const server = createServer({}, {
    adminSessions: {
      isConfigured: true,
      authenticate: () => true,
      async createSession() {
        return {
          cookie: 'admin_session=test-token; HttpOnly; Secure; Path=/',
          admin: { email: 'admin@example.com', role: 'Admin', name: 'Store Admin' },
        };
      },
    },
  });
  server.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  context.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const address = server.address();

  const response = await fetch(`http://127.0.0.1:${address.port}/api/auth/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'admin@example.com', password: 'a-valid-admin-password' }),
  });

  assert.equal(response.status, 200);
  assert.match(response.headers.get('set-cookie'), /admin_session=test-token/);
  assert.deepEqual((await response.json()).admin, {
    email: 'admin@example.com',
    role: 'Admin',
    name: 'Store Admin',
  });
});

test('protects dashboard and costume mutations with a server-verified admin session', async (context) => {
  let costume = { id: 1, name: 'Royal Maharaja', image: 'image-url' };
  const store = {
    async getCatalog() { return { initialized: true, dresses: [costume], bookings: [] }; },
    async getDashboard() { return { initialized: true, dresses: [costume], bookings: [], users: [] }; },
    async saveCostume(value) { costume = value; return costume; },
    async deleteCostume(id) { return id === costume.id; },
  };
  const server = createServer(store);
  server.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  context.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const deniedDashboard = await fetch(`${baseUrl}/api/admin/dashboard`);
  assert.equal(deniedDashboard.status, 401);
  const deniedWrite = await fetch(`${baseUrl}/api/admin/costumes/1`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(costume),
  });
  assert.equal(deniedWrite.status, 401);

  const badLogin = await fetch(`${baseUrl}/api/auth/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'admin@example.com', password: 'wrong-password' }),
  });
  assert.equal(badLogin.status, 401);

  const login = await fetch(`${baseUrl}/api/auth/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'ADMIN@example.com', password: 'a-test-admin-password' }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];

  const dashboard = await fetch(`${baseUrl}/api/admin/dashboard`, { headers: { Cookie: cookie } });
  assert.equal(dashboard.status, 200);
  assert.equal((await dashboard.json()).dresses[0].name, 'Royal Maharaja');

  const update = await fetch(`${baseUrl}/api/admin/costumes/1`, {
    method: 'PUT',
    headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 1, name: 'Updated costume', image: 'updated-image' }),
  });
  assert.equal(update.status, 200);
  assert.equal((await update.json()).dress.name, 'Updated costume');
});

test('requires verified signup and a registered password for customer login', async (context) => {
  let emailVerified = false;
  let customer = null;
  const store = {
    async getCustomerByEmail(email) {
      return customer?.email === email ? customer : null;
    },
    async getCustomerById(id) {
      return customer?._id === id ? customer : null;
    },
    async registerCustomerAccount(fields) {
      customer = {
        ...fields,
        _id: 'customer-1',
        phone: '',
        address: '',
        previousEmails: [],
        orders: 0,
        status: 'Active',
      };
      return customer;
    },
    async updateCustomerProfile(id, fields) {
      if (customer?._id !== id) return null;
      customer = { ...customer, ...fields };
      return customer;
    },
  };
  const otp = {
    async send() { return { status: 200, message: 'Sent.' }; },
    verify() { return { status: 200, message: 'Verified.' }; },
    consumeVerified(email) {
      if (email !== 'family@example.com' || !emailVerified) return false;
      emailVerified = false;
      return true;
    },
  };
  const server = createServer(store, { otp });
  server.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  context.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const sendJson = (url, body, headers = {}) => fetch(`${baseUrl}${url}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const credentials = { name: 'Family', email: 'family@example.com', password: 'family-password' };

  assert.equal((await sendJson('/api/auth/customer/register', credentials)).status, 403);
  const invalidLogin = await sendJson('/api/auth/customer/login', credentials);
  assert.equal(invalidLogin.status, 401);

  emailVerified = true;
  const registration = await sendJson('/api/auth/customer/register', credentials);
  assert.equal(registration.status, 201);
  assert.equal((await registration.json()).customer.passwordHash, undefined);
  assert.match(registration.headers.get('set-cookie'), /HttpOnly/);

  const rejectedDuplicate = await sendJson('/api/auth/customer/register', credentials);
  assert.equal(rejectedDuplicate.status, 409);

  const invalidPassword = await sendJson('/api/auth/customer/login', { ...credentials, password: 'wrong-password' });
  assert.equal(invalidPassword.status, 401);
  const login = await sendJson('/api/auth/customer/login', credentials);
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];

  const session = await fetch(`${baseUrl}/api/auth/customer/session`, { headers: { Cookie: cookie } });
  assert.equal(session.status, 200);
  assert.equal((await session.json()).customer.email, 'family@example.com');
});

test('allows only an administrator to delete a customer and invalidate their session', async (context) => {
  const customerId = 'customer-to-delete';
  let customer = {
    _id: customerId,
    name: 'Customer to remove',
    email: 'remove@example.com',
    phone: '9876543210',
    previousEmails: ['old@example.com'],
    passwordHash: await hashCustomerPassword('customer-password'),
  };
  let bookings = [{ id: 'booking-to-remove', customerEmail: customer.email }];
  const store = {
    async getCustomerByEmail(email) {
      return customer?.email === email ? customer : null;
    },
    async getCustomerById(id) {
      return customer && String(customer._id) === String(id) ? customer : null;
    },
    async deleteCustomer(id) {
      if (!customer || String(customer._id) !== String(id)) return false;
      const deletedId = String(customer._id);
      customer = null;
      bookings = [];
      return deletedId;
    },
    async getDashboard() {
      return { initialized: true, dresses: [], bookings, users: customer ? [{ id: customerId, name: customer.name }] : [] };
    },
  };
  const server = createServer(store);
  server.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  context.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const sendJson = (url, body) => fetch(`${baseUrl}${url}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  const customerLogin = await sendJson('/api/auth/customer/login', {
    email: 'remove@example.com',
    password: 'customer-password',
  });
  const customerCookie = customerLogin.headers.get('set-cookie').split(';')[0];

  const denied = await fetch(`${baseUrl}/api/admin/customers/${customerId}`, { method: 'DELETE' });
  assert.equal(denied.status, 401);
  assert.ok(customer);

  const adminLogin = await sendJson('/api/auth/admin/login', {
    email: 'admin@example.com',
    password: 'a-test-admin-password',
  });
  const adminCookie = adminLogin.headers.get('set-cookie').split(';')[0];
  const deletion = await fetch(`${baseUrl}/api/admin/customers/${customerId}`, {
    method: 'DELETE',
    headers: { Cookie: adminCookie },
  });
  assert.equal(deletion.status, 200);
  const result = await deletion.json();
  assert.equal(result.dashboard.users.length, 0);
  assert.equal(result.dashboard.bookings.length, 0);
  assert.equal((await fetch(`${baseUrl}/api/auth/customer/session`, { headers: { Cookie: customerCookie } })).status, 401);

  const repeatedDeletion = await fetch(`${baseUrl}/api/admin/customers/${customerId}`, {
    method: 'DELETE',
    headers: { Cookie: adminCookie },
  });
  assert.equal(repeatedDeletion.status, 404);
});

test('keeps customer size profiles scoped to the signed-in owner and validates measurements', async (context) => {
  const profiles = [];
  const store = {
    async getCustomerSizeProfiles(customerId) {
      return profiles.filter((profile) => profile.ownerId === customerId).map(({ ownerId, ...profile }) => profile);
    },
    async saveCustomerSizeProfile(customerId, profile) {
      const saved = { ...profile, ownerId: customerId };
      profiles.push(saved);
      const { ownerId, ...safeProfile } = saved;
      return safeProfile;
    },
    async updateCustomerSizeProfile(customerId, profile) {
      const index = profiles.findIndex((item) => item.id === profile.id && item.ownerId === customerId);
      if (index < 0) return null;
      profiles[index] = { ...profiles[index], ...profile };
      const { ownerId, ...safeProfile } = profiles[index];
      return safeProfile;
    },
    async deleteCustomerSizeProfile(customerId, id) {
      const index = profiles.findIndex((item) => item.id === id && item.ownerId === customerId);
      if (index < 0) return false;
      profiles.splice(index, 1);
      return true;
    },
  };
  const customerSessions = {
    async getSession(request) {
      if (request.headers.cookie === 'customer_session=one') return { customerId: 'owner-one' };
      if (request.headers.cookie === 'customer_session=two') return { customerId: 'owner-two' };
      return null;
    },
  };
  const server = createServer(store, { customerSessions });
  server.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  context.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const profile = { name: 'Aarav', age: 7, height: 122, chest: 63, waist: 58, shoulder: 30, shoeSize: '2', notes: 'Room for layers' };
  const create = await fetch(`${baseUrl}/api/customer/size-profiles`, {
    method: 'POST',
    headers: { Cookie: 'customer_session=one', 'Content-Type': 'application/json' },
    body: JSON.stringify(profile),
  });
  assert.equal(create.status, 201);
  const createdProfile = (await create.json()).profile;
  assert.equal(createdProfile.customerId, undefined);

  const secondOwnerList = await fetch(`${baseUrl}/api/customer/size-profiles`, {
    headers: { Cookie: 'customer_session=two' },
  });
  assert.deepEqual((await secondOwnerList.json()).profiles, []);
  const crossOwnerEdit = await fetch(`${baseUrl}/api/customer/size-profiles/${createdProfile.id}`, {
    method: 'PUT',
    headers: { Cookie: 'customer_session=two', 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...profile, name: 'Not Aarav' }),
  });
  assert.equal(crossOwnerEdit.status, 404);

  const invalid = await fetch(`${baseUrl}/api/customer/size-profiles`, {
    method: 'POST',
    headers: { Cookie: 'customer_session=one', 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...profile, chest: 900 }),
  });
  assert.equal(invalid.status, 400);
  assert.equal((await fetch(`${baseUrl}/api/customer/size-profiles`)).status, 401);
});

test('creates rental requests as pending and rejects overlapping inventory reservations', async (context) => {
  const dress = { id: 1, name: 'Royal Maharaja', price: 799, buyPrice: 2499, stock: 1, isSellable: true };
  const bookings = [];
  const store = {
    async getCatalog() { return { initialized: true, dresses: [dress], bookings: [...bookings] }; },
    async reserveBooking(booking, isAvailable) {
      if (!isAvailable(dress, bookings)) return { available: false, created: false };
      const savedBooking = { ...booking, dressName: dress.name };
      bookings.push(savedBooking);
      return { available: true, created: true, booking: savedBooking, customer: {} };
    },
  };
  const server = createServer(store);
  server.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  context.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const start = new Date();
  start.setDate(start.getDate() + 2);
  const end = new Date(start);
  end.setDate(end.getDate() + 2);
  const toDate = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const request = {
    dressId: 1,
    mode: 'rent',
    quantity: 1,
    startDate: toDate(start),
    endDate: toDate(end),
    customerName: 'Family',
    customerPhone: '9876543210',
    customerEmail: 'family@example.com',
    customerAddress: '1 Test Road',
  };
  const createRequest = () => fetch(`${baseUrl}/api/bookings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });

  const first = await createRequest();
  assert.equal(first.status, 201);
  assert.equal((await first.json()).booking.status, 'Pending');
  assert.equal(bookings[0].returnStatus, 'Pending');
  const overlap = await createRequest();
  assert.equal(overlap.status, 409);
  assert.equal(bookings.length, 1);
});

test('submits group enquiries, protects status lookup with email, and saves an admin quotation', async (context) => {
  const enquiries = new Map();
  const bookings = [];
  let mailedQuotation = null;
  const dresses = [
    { id: 'krishna-id', name: 'Krishna', stock: 20 },
    { id: 'radha-id', name: 'Radha', stock: 20 },
  ];
  const store = {
    async createBulkEnquiry(enquiry) { enquiries.set(enquiry.id, enquiry); return enquiry; },
    async getPublicBulkEnquiry(id, email) {
      const enquiry = enquiries.get(id);
      return enquiry?.email === email ? { id, status: enquiry.status, updatedAt: enquiry.updatedAt } : null;
    },
    async getBulkEnquiries() { return [...enquiries.values()]; },
    async getBulkEnquiry(id) { return enquiries.get(id) || null; },
    async getDashboard() { return { dresses, bookings }; },
    async updateBulkEnquiry(id, fields) {
      const enquiry = { ...enquiries.get(id), ...fields };
      enquiries.set(id, enquiry);
      return enquiry;
    },
    async convertBulkEnquiry(id, newBookings, canReserve) {
      const available = newBookings.every((booking) => {
        const dress = dresses.find((item) => item.id === booking.dressId);
        return dress && canReserve(dress, bookings, booking);
      });
      if (!available) return { converted: false };
      bookings.push(...newBookings);
      const enquiry = { ...enquiries.get(id), status: 'Processing' };
      enquiries.set(id, enquiry);
      return { converted: true, bookings: newBookings };
    },
  };
  const adminSessions = {
    async getSession(request) {
      return request.headers.cookie === 'admin_session=valid' ? { role: 'Admin' } : null;
    },
  };
  const server = createServer(store, {
    adminSessions,
    emailSender: async (message) => { mailedQuotation = message; },
  });
  server.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  context.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const eventDate = new Date();
  eventDate.setDate(eventDate.getDate() + 10);
  const eventDateValue = `${eventDate.getFullYear()}-${String(eventDate.getMonth() + 1).padStart(2, '0')}-${String(eventDate.getDate()).padStart(2, '0')}`;
  const enquiryBody = {
    schoolName: 'Rainbow School',
    contactName: 'Riya Sharma',
    phone: '9876543210',
    email: 'riya@example.com',
    eventName: 'Annual Day',
    eventDate: eventDateValue,
    fulfillment: 'delivery',
    participants: 30,
    requirements: [
      { costumeName: 'Krishna', quantity: 10, ageGroup: '6-8', preferredSizes: 'S: 4, M: 6', mode: 'rent' },
      { costumeName: 'Radha', quantity: 8, ageGroup: '6-8', preferredSizes: 'M: 8', mode: 'buy' },
    ],
    additionalInstructions: 'Deliver before 9 am.',
  };
  const create = await fetch(`${baseUrl}/api/bulk-enquiries`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(enquiryBody),
  });
  assert.equal(create.status, 201);
  const { id } = await create.json();

  const privateLookup = await fetch(`${baseUrl}/api/bulk-enquiries/${id}?email=other%40example.com`);
  assert.equal(privateLookup.status, 404);
  const lookup = await fetch(`${baseUrl}/api/bulk-enquiries/${id}?email=riya%40example.com`);
  const publicStatus = await lookup.json();
  assert.equal(publicStatus.status, 'Pending');
  assert.equal(publicStatus.email, undefined);
  assert.equal((await fetch(`${baseUrl}/api/admin/bulk-enquiries`)).status, 401);

  const update = await fetch(`${baseUrl}/api/admin/bulk-enquiries/${id}`, {
    method: 'PATCH',
    headers: { Cookie: 'admin_session=valid', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      status: 'Quotation Sent',
      requirements: enquiryBody.requirements.map((line) => ({ ...line, quotedUnitPrice: 500 })),
      discount: 1000,
      deliveryCharge: 250,
      advancePaid: 2000,
    }),
  });
  assert.equal(update.status, 200);
  const updatedEnquiry = (await update.json()).enquiry;
  assert.equal(updatedEnquiry.quotation.subtotal, 9000);
  assert.equal(updatedEnquiry.quotation.total, 8250);
  assert.equal(updatedEnquiry.quotation.balance, 6250);

  const sendQuotation = await fetch(`${baseUrl}/api/admin/bulk-enquiries/${id}/send-quotation`, {
    method: 'POST',
    headers: { Cookie: 'admin_session=valid' },
  });
  assert.equal(sendQuotation.status, 200);
  assert.equal(mailedQuotation.to, 'riya@example.com');
  assert.match(mailedQuotation.text, /Remaining balance: ₹6,250/);

  const confirm = await fetch(`${baseUrl}/api/admin/bulk-enquiries/${id}`, {
    method: 'PATCH',
    headers: { Cookie: 'admin_session=valid', 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'Confirmed' }),
  });
  assert.equal(confirm.status, 200);
  const convert = await fetch(`${baseUrl}/api/admin/bulk-enquiries/${id}/convert`, {
    method: 'POST',
    headers: { Cookie: 'admin_session=valid' },
  });
  assert.equal(convert.status, 200);
  const convertedBookings = (await convert.json()).bookings;
  assert.equal(convertedBookings.length, 2);
  assert.ok(Math.abs(convertedBookings.reduce((total, booking) => total + booking.total, 0) - 8250) < 0.001);
  assert.equal(convertedBookings.reduce((total, booking) => total + booking.bulkDiscountAllocated, 0), 1000);
  assert.equal(convertedBookings.reduce((total, booking) => total + booking.bulkDeliveryAllocated, 0), 250);
  assert.equal((await store.getBulkEnquiry(id)).status, 'Processing');
});

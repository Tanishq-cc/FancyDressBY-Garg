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

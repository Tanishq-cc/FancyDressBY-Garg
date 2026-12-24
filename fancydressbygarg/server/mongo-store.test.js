'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createMongoStore } = require('./mongo-store');

function matches(document, filter) {
  return Object.entries(filter).every(([key, value]) => {
    if (key === '$or') return value.some((condition) => matches(document, condition));
    if (value && typeof value === 'object' && '$in' in value) return value.$in.includes(document[key]);
    if (value && typeof value === 'object' && '$exists' in value) {
      return (document[key] !== undefined) === value.$exists;
    }
    return document[key] === value;
  });
}

function createFakeDatabase() {
  const collections = new Map();
  return {
    collection(name) {
      if (!collections.has(name)) collections.set(name, []);
      const documents = collections.get(name);
      return {
        async createIndex() {},
        async findOne(filter) {
          return documents.find((document) => matches(document, filter)) || null;
        },
        find(filter = {}, options = {}) {
          let selected = documents.filter((document) => matches(document, filter));
          if (options.projection) {
            const keys = Object.keys(options.projection).filter((key) => options.projection[key]);
            selected = selected.map((document) => Object.fromEntries(
              Object.entries(document).filter(([key]) => key === '_id' || keys.includes(key)),
            ));
          }
          return {
            sort(sortFields) {
              const [[key, direction]] = Object.entries(sortFields);
              selected = [...selected].sort((first, second) => String(first[key] || '').localeCompare(String(second[key] || '')) * direction);
              return this;
            },
            async toArray() {
              return selected;
            },
          };
        },
        async insertMany(items) {
          documents.push(...items.map((item) => ({ ...item, _id: item._id || `${name}-${documents.length}` })));
        },
        async insertOne(item) {
          const insertedId = item._id || `${name}-${documents.length}`;
          documents.push({ ...item, _id: insertedId });
          return { insertedId };
        },
        async updateOne(filter, update, options = {}) {
          let document = documents.find((item) => matches(item, filter));
          const inserted = !document;
          if (!document && options.upsert) {
            document = { ...filter, ...(update.$setOnInsert || {}), _id: filter._id || `${name}-${documents.length}` };
            documents.push(document);
          }
          if (!document) return { upsertedCount: 0 };
          const original = JSON.stringify(document);
          Object.assign(document, update.$set || {});
          for (const [key, increment] of Object.entries(update.$inc || {})) {
            document[key] = (document[key] || 0) + increment;
          }
          return {
            upsertedCount: inserted ? 1 : 0,
            modifiedCount: original === JSON.stringify(document) ? 0 : 1,
          };
        },
        async deleteOne(filter) {
          const index = documents.findIndex((document) => matches(document, filter));
          if (index < 0) return { deletedCount: 0 };
          documents.splice(index, 1);
          return { deletedCount: 1 };
        },
        async deleteMany(filter) {
          for (let index = documents.length - 1; index >= 0; index -= 1) {
            if (matches(documents[index], filter)) documents.splice(index, 1);
          }
        },
      };
    },
  };
}

test('bootstraps a shared store and keeps customer details out of the public catalog', async () => {
  const store = createMongoStore(createFakeDatabase());
  await store.initialize();
  const firstSnapshot = {
    dresses: [{ id: 1, name: 'Royal Maharaja', price: 799 }],
    bookings: [{ id: 'booking-1', dressId: 1, mode: 'rent', quantity: 1, customerEmail: 'family@example.com' }],
    users: [{ name: 'Family', email: 'family@example.com', phone: '9876543210', orders: 1 }],
  };

  assert.equal(await store.bootstrap(firstSnapshot), true);
  assert.equal(await store.bootstrap({ dresses: [], bookings: [], users: [] }), false);
  assert.deepEqual((await store.getDashboard()).dresses, firstSnapshot.dresses);
  const catalog = await store.getCatalog();
  assert.deepEqual(catalog.dresses, firstSnapshot.dresses);
  assert.equal(catalog.bookings[0].customerEmail, undefined);
  assert.equal(catalog.bookings[0].dressId, 1);
});

test('saves and deletes costume edits and increments repeat customer orders', async () => {
  const store = createMongoStore(createFakeDatabase());
  await store.initialize();
  await store.bootstrap({ dresses: [{ id: 1, name: 'Old name' }], bookings: [], users: [] });

  assert.deepEqual(await store.saveCostume({ id: 1, name: 'New name', image: 'image-url' }), {
    id: 1,
    name: 'New name',
    image: 'image-url',
  });
  assert.equal(await store.deleteCostume(1), true);
  assert.equal(await store.deleteCostume(1), false);

  const first = await store.upsertCustomer({ name: 'Family', email: 'family@example.com', phone: '9876543210' }, { incrementOrders: true });
  const second = await store.upsertCustomer({ name: 'Family', email: 'family@example.com', phone: '9876543210' }, { incrementOrders: true });
  assert.equal(first.orders, 1);
  assert.equal(second.orders, 2);
});

test('registers customers, claims legacy records, updates profiles, and omits password hashes from admin data', async () => {
  const store = createMongoStore(createFakeDatabase());
  await store.initialize();
  await store.bootstrap({ dresses: [], bookings: [], users: [] });
  await store.upsertCustomer({
    name: 'Walk-in Family',
    email: 'family@example.com',
    phone: '9876543210',
    joined: '24 Dec 2026',
    orders: 2,
  });
  const legacyCustomer = await store.getCustomerByEmail('family@example.com');

  const registered = await store.registerCustomerAccount({
    name: 'Registered Family',
    email: 'family@example.com',
    passwordHash: 'scrypt$hash',
    joined: '24 Dec 2026',
  });
  assert.equal(registered._id, legacyCustomer._id);
  assert.equal(registered.passwordHash, 'scrypt$hash');
  assert.equal(registered.orders, 2);
  assert.equal(await store.registerCustomerAccount({
    name: 'Duplicate',
    email: 'family@example.com',
    passwordHash: 'another-hash',
    joined: '24 Dec 2026',
  }), null);

  const updated = await store.updateCustomerProfile(registered._id, {
    name: 'Updated Family',
    email: 'new-family@example.com',
    phone: '9999999999',
    address: '1 Test Road',
  });
  assert.deepEqual(updated.previousEmails, ['family@example.com']);
  assert.equal(updated.passwordHash, 'scrypt$hash');
  assert.deepEqual((await store.getDashboard()).users, [{
    id: String(registered._id),
    name: 'Updated Family',
    email: 'new-family@example.com',
    phone: '9999999999',
    orders: 2,
    joined: '24 Dec 2026',
    status: 'Active',
    address: '1 Test Road',
    previousEmails: ['family@example.com'],
  }]);

  const newAccount = await store.registerCustomerAccount({
    name: 'New Family',
    email: 'fresh-family@example.com',
    passwordHash: 'scrypt$new-hash',
    joined: '24 Dec 2026',
  });
  assert.equal(newAccount.email, 'fresh-family@example.com');
  assert.equal(newAccount.passwordHash, 'scrypt$new-hash');
  assert.equal((await store.getDashboard()).users.some((user) => 'passwordHash' in user), false);
});

test('deletes a customer and bookings tied to current, previous, or phone contact details', async () => {
  const store = createMongoStore(createFakeDatabase());
  await store.initialize();
  await store.bootstrap({ dresses: [], bookings: [], users: [] });
  await store.upsertCustomer({
    name: 'Customer to remove',
    email: 'current@example.com',
    previousEmails: ['old@example.com'],
    phone: '9876543210',
    joined: '24 Dec 2026',
  });
  const customer = await store.getCustomerByEmail('current@example.com');
  await store.saveBooking({ id: 'old-email-booking', customerEmail: 'old@example.com', customerPhone: '' });
  await store.saveBooking({ id: 'phone-booking', customerEmail: '', customerPhone: '9876543210' });
  await store.saveBooking({ id: 'unrelated-booking', customerEmail: 'other@example.com', customerPhone: '9999999999' });

  assert.equal(await store.deleteCustomer(String(customer._id)), String(customer._id));
  assert.equal(await store.deleteCustomer(String(customer._id)), false);
  const dashboard = await store.getDashboard();
  assert.equal(dashboard.users.length, 0);
  assert.deepEqual(dashboard.bookings.map((booking) => booking.id), ['unrelated-booking']);
});

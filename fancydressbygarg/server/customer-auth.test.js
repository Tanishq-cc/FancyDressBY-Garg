'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  createCustomerSessions,
  createMongoCustomerSessions,
  hashCustomerPassword,
  verifyCustomerPassword,
} = require('./customer-auth');

function createFakeSessionCollection() {
  const documents = new Map();
  const matches = (document, filter) => Object.entries(filter).every(([key, value]) => {
    if (value && typeof value === 'object' && '$gt' in value) return document[key] > value.$gt;
    return document[key] === value;
  });
  return {
    async createIndex() {},
    async insertOne(document) {
      documents.set(document._id, document);
    },
    async findOne(filter) {
      return [...documents.values()].find((document) => matches(document, filter)) || null;
    },
    async deleteOne(filter) {
      const document = [...documents.values()].find((item) => matches(item, filter));
      if (document) documents.delete(document._id);
      return { deletedCount: Number(Boolean(document)) };
    },
    async deleteMany(filter) {
      let deletedCount = 0;
      for (const document of documents.values()) {
        if (matches(document, filter)) {
          documents.delete(document._id);
          deletedCount += 1;
        }
      }
      return { deletedCount };
    },
  };
}

test('hashes customer passwords and verifies only the matching password', async () => {
  const hash = await hashCustomerPassword('family-password');

  assert.match(hash, /^scrypt\$[a-f\d]{32}\$[a-f\d]{128}$/i);
  assert.equal(await verifyCustomerPassword('family-password', hash), true);
  assert.equal(await verifyCustomerPassword('different-password', hash), false);
  assert.equal(await verifyCustomerPassword('family-password', 'invalid'), false);
});

test('creates expiring HttpOnly customer sessions', () => {
  let currentTime = 1000;
  const sessions = createCustomerSessions({ now: () => currentTime });
  const cookie = sessions.createSession('customer-1');
  const token = cookie.match(/^house_of_garg_customer=([^;]+)/)[1];
  const request = { headers: { cookie: `other=value; house_of_garg_customer=${token}` } };

  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  assert.deepEqual(sessions.getSession(request), { customerId: 'customer-1' });
  currentTime += 8 * 60 * 60 * 1000;
  assert.equal(sessions.getSession(request), null);
});

test('revokes every active session belonging to a deleted customer', () => {
  const sessions = createCustomerSessions();
  const firstCookie = sessions.createSession('customer-1');
  const secondCookie = sessions.createSession('customer-1');
  const otherCookie = sessions.createSession('customer-2');
  const requestFor = (cookie) => ({ headers: { cookie: cookie.split(';')[0] } });

  sessions.revokeCustomer('customer-1');

  assert.equal(sessions.getSession(requestFor(firstCookie)), null);
  assert.equal(sessions.getSession(requestFor(secondCookie)), null);
  assert.deepEqual(sessions.getSession(requestFor(otherCookie)), { customerId: 'customer-2' });
});

test('shares Mongo-backed customer sessions across serverless instances and revokes them', async () => {
  let currentTime = 1000;
  const collection = createFakeSessionCollection();
  const firstInstance = createMongoCustomerSessions({ collection, now: () => currentTime });
  const secondInstance = createMongoCustomerSessions({ collection, now: () => currentTime });
  await firstInstance.initialize();
  const cookie = await firstInstance.createSession('customer-1');
  const request = { headers: { cookie: cookie.split(';')[0] } };

  assert.deepEqual(await secondInstance.getSession(request), { customerId: 'customer-1' });
  await secondInstance.revokeCustomer('customer-1');
  assert.equal(await firstInstance.getSession(request), null);

  const nextCookie = await firstInstance.createSession('customer-2');
  const nextRequest = { headers: { cookie: nextCookie.split(';')[0] } };
  currentTime += 8 * 60 * 60 * 1000;
  assert.equal(await secondInstance.getSession(nextRequest), null);
});

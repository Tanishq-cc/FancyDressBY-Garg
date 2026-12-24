'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createAdminSessions, createMongoAdminSessions } = require('./admin-sessions');

function createFakeSessionCollection() {
  const documents = new Map();
  return {
    async createIndex() {},
    async insertOne(document) {
      documents.set(document._id, document);
    },
    async findOne(filter) {
      const session = documents.get(filter._id);
      if (!session || session.expiresAt <= filter.expiresAt.$gt) return null;
      return session;
    },
    async deleteOne(filter) {
      const existed = documents.delete(filter._id);
      return { deletedCount: Number(existed) };
    },
  };
}

test('authenticates configured admin credentials and expires HttpOnly sessions', () => {
  let currentTime = 1000;
  const sessions = createAdminSessions({
    email: 'admin@example.com',
    password: 'a-unique-admin-secret',
    now: () => currentTime,
  });

  assert.equal(sessions.isConfigured, true);
  assert.equal(sessions.authenticate('ADMIN@example.com', 'a-unique-admin-secret'), true);
  assert.equal(sessions.authenticate('admin@example.com', 'wrong-password'), false);

  const created = sessions.createSession();
  assert.match(created.cookie, /HttpOnly/);
  assert.match(created.cookie, /SameSite=Strict/);
  assert.deepEqual(sessions.getSession({ headers: { cookie: created.cookie.split(';')[0] } }), {
    email: 'admin@example.com',
    role: 'Admin',
  });

  currentTime += 8 * 60 * 60 * 1000;
  assert.equal(sessions.getSession({ headers: { cookie: created.cookie.split(';')[0] } }), null);
});

test('rejects missing and short administrator credentials', () => {
  assert.equal(createAdminSessions({ email: '', password: '' }).isConfigured, false);
  assert.equal(createAdminSessions({ email: 'admin@example.com', password: 'short' }).isConfigured, false);
});

test('shares Mongo-backed administrator sessions across serverless instances', async () => {
  const collection = createFakeSessionCollection();
  const options = {
    email: 'admin@example.com',
    password: 'a-unique-admin-secret',
    collection,
  };
  const firstInstance = createMongoAdminSessions(options);
  const secondInstance = createMongoAdminSessions(options);
  await firstInstance.initialize();
  const created = await firstInstance.createSession();
  const request = { headers: { cookie: created.cookie.split(';')[0] } };

  assert.deepEqual(await secondInstance.getSession(request), {
    email: 'admin@example.com',
    role: 'Admin',
  });
  await secondInstance.clearSession(request);
  assert.equal(await firstInstance.getSession(request), null);
});

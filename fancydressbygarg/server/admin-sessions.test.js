'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createAdminSessions } = require('./admin-sessions');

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

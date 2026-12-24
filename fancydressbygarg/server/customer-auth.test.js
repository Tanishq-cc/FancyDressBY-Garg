'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createCustomerSessions, hashCustomerPassword, verifyCustomerPassword } = require('./customer-auth');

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

'use strict';

const { promisify } = require('node:util');
const { randomBytes, scrypt, timingSafeEqual } = require('node:crypto');

const scryptAsync = promisify(scrypt);
const PASSWORD_KEY_LENGTH = 64;
const SESSION_COOKIE = 'house_of_garg_customer';
const SESSION_LIFETIME_SECONDS = 8 * 60 * 60;

async function hashCustomerPassword(password) {
  const salt = randomBytes(16);
  const key = await scryptAsync(String(password), salt, PASSWORD_KEY_LENGTH);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}

async function verifyCustomerPassword(password, encodedHash) {
  const [algorithm, saltHex, keyHex] = String(encodedHash || '').split('$');
  if (algorithm !== 'scrypt' || !/^[a-f\d]{32}$/i.test(saltHex) || !/^[a-f\d]{128}$/i.test(keyHex)) return false;
  const salt = Buffer.from(saltHex, 'hex');
  const expected = Buffer.from(keyHex, 'hex');
  const actual = await scryptAsync(String(password), salt, PASSWORD_KEY_LENGTH);
  return timingSafeEqual(expected, actual);
}

function readCookie(request) {
  const cookies = String(request.headers.cookie || '').split(';');
  const cookie = cookies.map((part) => part.trim()).find((part) => part.startsWith(`${SESSION_COOKIE}=`));
  return cookie ? cookie.slice(SESSION_COOKIE.length + 1) : '';
}

function createCustomerSessions({ secure = false, now = Date.now } = {}) {
  const sessions = new Map();
  const makeCookie = (token, maxAge) => `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;

  return {
    createSession(customerId) {
      const token = randomBytes(32).toString('base64url');
      sessions.set(token, { customerId, expiresAt: now() + SESSION_LIFETIME_SECONDS * 1000 });
      return makeCookie(token, SESSION_LIFETIME_SECONDS);
    },

    getSession(request) {
      const token = readCookie(request);
      const session = sessions.get(token);
      if (!session) return null;
      if (session.expiresAt <= now()) {
        sessions.delete(token);
        return null;
      }
      return { customerId: session.customerId };
    },

    clearSession(request) {
      sessions.delete(readCookie(request));
      return makeCookie('', 0);
    },

    revokeCustomer(customerId) {
      for (const [token, session] of sessions) {
        if (String(session.customerId) === String(customerId)) sessions.delete(token);
      }
    },
  };
}

module.exports = { createCustomerSessions, hashCustomerPassword, verifyCustomerPassword };

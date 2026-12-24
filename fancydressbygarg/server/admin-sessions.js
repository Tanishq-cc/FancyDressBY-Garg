'use strict';

const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');

const SESSION_COOKIE = 'house_of_garg_admin';
const SESSION_LIFETIME_SECONDS = 8 * 60 * 60;

const digest = (value) => createHash('sha256').update(String(value)).digest();

function getCookie(request, name) {
  const cookies = String(request.headers.cookie || '').split(';');
  const cookie = cookies.map((part) => part.trim()).find((part) => part.startsWith(`${name}=`));
  return cookie ? cookie.slice(name.length + 1) : '';
}

function createAdminSessions({ email, password, secure = false, now = Date.now }) {
  const sessions = new Map();
  const configuredEmail = String(email || '').trim().toLowerCase();
  const configuredPassword = String(password || '');

  function setCookie(token, maxAge) {
    return `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
  }

  function sessionForRequest(request) {
    const token = getCookie(request, SESSION_COOKIE);
    const expiresAt = sessions.get(token);
    if (!expiresAt) return null;
    if (expiresAt <= now()) {
      sessions.delete(token);
      return null;
    }
    return { email: configuredEmail, role: 'Admin' };
  }

  return {
    isConfigured: Boolean(configuredEmail && configuredPassword.length >= 12),

    authenticate(inputEmail, inputPassword) {
      if (!this.isConfigured) return false;
      const emailMatches = timingSafeEqual(digest(String(inputEmail || '').trim().toLowerCase()), digest(configuredEmail));
      const passwordMatches = timingSafeEqual(digest(String(inputPassword || '')), digest(configuredPassword));
      return emailMatches && passwordMatches;
    },

    createSession() {
      const token = randomBytes(32).toString('base64url');
      sessions.set(token, now() + SESSION_LIFETIME_SECONDS * 1000);
      return { cookie: setCookie(token, SESSION_LIFETIME_SECONDS), admin: { email: configuredEmail, role: 'Admin', name: 'Store Admin' } };
    },

    getSession: sessionForRequest,

    clearSession(request) {
      sessions.delete(getCookie(request, SESSION_COOKIE));
      return setCookie('', 0);
    },
  };
}

function createMongoAdminSessions({ email, password, collection, secure = false, now = Date.now }) {
  const configuredEmail = String(email || '').trim().toLowerCase();
  const configuredPassword = String(password || '');
  const hashToken = (token) => createHash('sha256').update(token).digest('hex');
  const setCookie = (token, maxAge) => `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;

  return {
    isConfigured: Boolean(configuredEmail && configuredPassword.length >= 12),

    authenticate(inputEmail, inputPassword) {
      if (!this.isConfigured) return false;
      const emailMatches = timingSafeEqual(digest(String(inputEmail || '').trim().toLowerCase()), digest(configuredEmail));
      const passwordMatches = timingSafeEqual(digest(String(inputPassword || '')), digest(configuredPassword));
      return emailMatches && passwordMatches;
    },

    async initialize() {
      await collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    },

    async createSession() {
      const token = randomBytes(32).toString('base64url');
      const expiresAt = new Date(now() + SESSION_LIFETIME_SECONDS * 1000);
      await collection.insertOne({ _id: hashToken(token), email: configuredEmail, expiresAt });
      return {
        cookie: setCookie(token, SESSION_LIFETIME_SECONDS),
        admin: { email: configuredEmail, role: 'Admin', name: 'Store Admin' },
      };
    },

    async getSession(request) {
      const token = getCookie(request, SESSION_COOKIE);
      if (!token) return null;
      const session = await collection.findOne({ _id: hashToken(token), expiresAt: { $gt: new Date(now()) } });
      return session ? { email: configuredEmail, role: 'Admin' } : null;
    },

    async clearSession(request) {
      const token = getCookie(request, SESSION_COOKIE);
      if (token) await collection.deleteOne({ _id: hashToken(token) });
      return setCookie('', 0);
    },
  };
}

module.exports = { createAdminSessions, createMongoAdminSessions };

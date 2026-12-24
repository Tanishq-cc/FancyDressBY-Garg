'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { BSON } = require('mongodb');
const { createMongoOtpService, createOtpService } = require('./otp-service');

function createFakeOtpCollection() {
  const documents = new Map();
  const toBuffer = (value) => Buffer.isBuffer(value)
    ? value
    : value && typeof value.value === 'function'
      ? value.value()
      : null;
  const valuesEqual = (first, second) => {
    const firstBuffer = toBuffer(first);
    const secondBuffer = toBuffer(second);
    if (firstBuffer && secondBuffer) return firstBuffer.equals(secondBuffer);
    if (first instanceof Date && second instanceof Date) return first.getTime() === second.getTime();
    return first === second;
  };
  const matches = (document, filter) => Object.entries(filter).every(([key, value]) => {
    if (key === '$or') return value.some((condition) => matches(document, condition));
    if (value && typeof value === 'object' && '$exists' in value) {
      return (document[key] !== undefined) === value.$exists;
    }
    if (value && typeof value === 'object' && '$gt' in value) return document[key] > value.$gt;
    if (value && typeof value === 'object' && '$lte' in value) return document[key] <= value.$lte;
    return valuesEqual(document[key], value);
  });
  return {
    async createIndex() {},
    async findOne(filter) {
      const document = [...documents.values()].find((item) => matches(item, filter));
      return document ? BSON.deserialize(BSON.serialize(document)) : null;
    },
    async updateOne(filter, update, options = {}) {
      let document = [...documents.values()].find((item) => matches(item, filter));
      let upsertedCount = 0;
      if (!document && options.upsert) {
        if (documents.has(filter._id)) throw Object.assign(new Error('Duplicate key'), { code: 11000 });
        document = { _id: filter._id };
        documents.set(document._id, document);
        upsertedCount = 1;
      }
      if (!document) return { matchedCount: 0, modifiedCount: 0, upsertedCount };
      const before = JSON.stringify(document, (_, value) => Buffer.isBuffer(value) ? value.toString('hex') : value);
      Object.assign(document, update.$set || {});
      for (const [key, increment] of Object.entries(update.$inc || {})) {
        document[key] = (document[key] || 0) + increment;
      }
      for (const key of Object.keys(update.$unset || {})) delete document[key];
      const after = JSON.stringify(document, (_, value) => Buffer.isBuffer(value) ? value.toString('hex') : value);
      return { matchedCount: 1, modifiedCount: before === after ? 0 : 1, upsertedCount };
    },
    async deleteOne(filter) {
      const document = [...documents.values()].find((item) => matches(item, filter));
      if (document) documents.delete(document._id);
      return { deletedCount: Number(Boolean(document)) };
    },
  };
}

test('sends and verifies a one-time email code', async () => {
  let sentCode;
  const service = createOtpService({
    sendEmail: async ({ code }) => { sentCode = code; },
    generateCode: () => '123456',
  });

  assert.deepEqual(await service.send(' Family@Example.com '), {
    status: 200,
    message: 'Verification code sent. Check your email.',
  });
  assert.equal(sentCode, '123456');
  assert.deepEqual(service.verify('family@example.com', '123456'), { status: 200, message: 'Email verified.' });
  assert.equal(service.consumeVerified(' Family@Example.com '), true);
  assert.equal(service.consumeVerified('family@example.com'), false);
  assert.equal(service.verify('family@example.com', '123456').status, 400);
});

test('validates email, limits resend rate, and expires codes', async () => {
  let currentTime = 1000;
  const service = createOtpService({
    sendEmail: async () => {},
    now: () => currentTime,
    generateCode: () => '123456',
  });

  assert.equal((await service.send('not-an-email')).status, 400);
  assert.equal((await service.send('family@example.com')).status, 200);
  assert.equal((await service.send('family@example.com')).status, 429);
  currentTime += 10 * 60 * 1000;
  assert.equal(service.verify('family@example.com', '123456').status, 400);
});

test('prevents duplicate codes while the email provider is still processing a send', async () => {
  let releaseSend;
  let notifySendStarted;
  const sendStarted = new Promise((resolve) => { notifySendStarted = resolve; });
  const finishSend = new Promise((resolve) => { releaseSend = resolve; });
  const service = createOtpService({
    sendEmail: () => {
      notifySendStarted();
      return finishSend;
    },
    generateCode: () => '123456',
  });

  const firstSend = service.send('family@example.com');
  await sendStarted;
  assert.equal((await service.send('family@example.com')).status, 429);
  releaseSend();
  assert.equal((await firstSend).status, 200);
});

test('expires the challenge after five incorrect verification attempts', async () => {
  const service = createOtpService({
    sendEmail: async () => {},
    generateCode: () => '123456',
  });
  await service.send('family@example.com');

  for (let attempt = 0; attempt < 4; attempt += 1) {
    assert.match(service.verify('family@example.com', '000000').message, /not correct/);
  }
  assert.match(service.verify('family@example.com', '000000').message, /Too many/);
  assert.match(service.verify('family@example.com', '123456').message, /expired or was not requested/);
});

test('does not claim a code was sent when the email provider fails', async () => {
  const service = createOtpService({
    sendEmail: async () => { throw new Error('provider unavailable'); },
    generateCode: () => '123456',
  });

  assert.equal((await service.send('family@example.com')).status, 502);
  assert.equal(service.verify('family@example.com', '123456').status, 400);
});

test('reports missing email-provider configuration with an actionable message', async () => {
  const service = createOtpService({
    sendEmail: async () => {
      throw Object.assign(new Error('Set valid SMTP settings in .env.'), { code: 'EMAIL_CONFIGURATION' });
    },
    generateCode: () => '123456',
  });

  assert.deepEqual(await service.send('family@example.com'), {
    status: 503,
    message: 'Set valid SMTP settings in .env.',
  });
  assert.equal(service.verify('family@example.com', '123456').status, 400);
});

test('shares Mongo-backed OTP challenges across serverless instances', async () => {
  let sentCode;
  const collection = createFakeOtpCollection();
  const options = {
    sendEmail: async ({ code }) => { sentCode = code; },
    collection,
    secret: 'a-stable-secret-with-at-least-32-characters',
    generateCode: () => '123456',
  };
  const sendingInstance = createMongoOtpService(options);
  const verificationInstance = createMongoOtpService(options);
  const registrationInstance = createMongoOtpService(options);
  await sendingInstance.initialize();

  assert.equal((await sendingInstance.send('family@example.com')).status, 200);
  assert.equal(sentCode, '123456');
  assert.deepEqual(await verificationInstance.verify('family@example.com', sentCode), {
    status: 200,
    message: 'Email verified.',
  });
  assert.equal(await registrationInstance.consumeVerified('family@example.com'), true);
  assert.equal(await sendingInstance.consumeVerified('family@example.com'), false);
});

test('requires a stable secret for persistent OTP verification', () => {
  assert.throws(() => createMongoOtpService({
    sendEmail: async () => {},
    collection: createFakeOtpCollection(),
    secret: 'short',
  }), /OTP_SECRET/);
});

'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createOtpService } = require('./otp-service');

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

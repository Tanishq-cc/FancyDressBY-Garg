'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createSmtpEmailSender } = require('./email-service');

const smtpSettings = {
  SMTP_HOST: 'smtp.mail.test',
  SMTP_PORT: '465',
  SMTP_SECURE: 'true',
  SMTP_USER: 'store-user',
  SMTP_PASS: 'store-password',
  SMTP_FROM: 'House of Garg <costumes@mail.test>',
};

test('sends verification codes over the configured SMTP transport', async () => {
  const sentMessages = [];
  const transportOptions = [];
  const sendEmail = createSmtpEmailSender({
    env: smtpSettings,
    createTransport: (options) => {
      transportOptions.push(options);
      return { sendMail: async (message) => { sentMessages.push(message); } };
    },
  });

  await sendEmail({ to: 'family@mail.test', code: '123456' });
  await sendEmail({ to: 'another-family@mail.test', code: '654321' });

  assert.deepEqual(transportOptions, [{
    host: 'smtp.mail.test',
    port: 465,
    secure: true,
    auth: { user: 'store-user', pass: 'store-password' },
  }]);
  assert.deepEqual(sentMessages, [
    {
      from: 'House of Garg <costumes@mail.test>',
      to: 'family@mail.test',
      subject: 'Your House of Garg verification code',
      text: 'Your House of Garg email verification code is 123456. It expires in 10 minutes. If you did not request this, you can ignore this email.',
    },
    {
      from: 'House of Garg <costumes@mail.test>',
      to: 'another-family@mail.test',
      subject: 'Your House of Garg verification code',
      text: 'Your House of Garg email verification code is 654321. It expires in 10 minutes. If you did not request this, you can ignore this email.',
    },
  ]);
});

test('requires complete non-placeholder SMTP settings', async () => {
  const sendEmail = createSmtpEmailSender({ env: { ...smtpSettings, SMTP_FROM: 'House of Garg <sender@placeholder.example>' } });

  await assert.rejects(
    sendEmail({ to: 'family@mail.test', code: '123456' }),
    (error) => error.code === 'EMAIL_CONFIGURATION',
  );
});

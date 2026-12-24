'use strict';

const nodemailer = require('nodemailer');

const CONFIGURATION_ERROR = 'Set valid SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS, and SMTP_FROM values in .env.';

function createSmtpEmailSender({ env = process.env, createTransport = nodemailer.createTransport } = {}) {
  let transport;

  return async ({ to, code, subject, text }) => {
    const host = String(env.SMTP_HOST || '').trim();
    const port = Number(env.SMTP_PORT);
    const secureValue = String(env.SMTP_SECURE || '').trim().toLowerCase();
    const user = String(env.SMTP_USER || '').trim();
    const password = String(env.SMTP_PASS || '');
    const from = String(env.SMTP_FROM || '').trim();

    if (
      !host
      || !Number.isInteger(port)
      || port < 1
      || port > 65535
      || !['true', 'false'].includes(secureValue)
      || !user
      || !password
      || !from
      || /\.example(?:>|$)/i.test(from)
    ) {
      throw Object.assign(new Error(CONFIGURATION_ERROR), { code: 'EMAIL_CONFIGURATION' });
    }

    if (!transport) {
      transport = createTransport({
        host,
        port,
        secure: secureValue === 'true',
        auth: { user, pass: password },
      });
    }

    await transport.sendMail({
      from,
      to,
      subject: subject || 'Your House of Garg verification code',
      text: text || `Your House of Garg email verification code is ${code}. It expires in 10 minutes. If you did not request this, you can ignore this email.`,
    });
  };
}

module.exports = { createSmtpEmailSender };

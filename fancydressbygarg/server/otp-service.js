'use strict';

const { createHmac, randomBytes, randomInt, timingSafeEqual } = require('node:crypto');

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const OTP_LIFETIME_MS = 10 * 60 * 1000;
const RESEND_WAIT_MS = 60 * 1000;
const MAX_ATTEMPTS = 5;

function asBuffer(value) {
  if (Buffer.isBuffer(value)) return value;
  if (value && typeof value.value === 'function') return value.value();
  return Buffer.from(value);
}

function createOtpService({ sendEmail, now = Date.now, generateCode = () => String(randomInt(0, 1000000)).padStart(6, '0') }) {
  const challenges = new Map();
  const verifiedEmails = new Map();
  const hashSecret = randomBytes(32);
  const hashCode = (email, code) => createHmac('sha256', hashSecret).update(`${email}:${code}`).digest();

  return {
    async send(emailAddress) {
      const email = String(emailAddress || '').trim().toLowerCase();
      if (!EMAIL_PATTERN.test(email) || email.length > 254) {
        return { status: 400, message: 'Enter a valid email address.' };
      }

      const currentTime = now();
      const existing = challenges.get(email);
      if (existing && currentTime - existing.sentAt < RESEND_WAIT_MS) {
        return { status: 429, message: 'Wait a minute before requesting another verification code.' };
      }

      const code = generateCode();
      const challenge = {
        codeHash: hashCode(email, code),
        expiresAt: currentTime + OTP_LIFETIME_MS,
        sentAt: currentTime,
        attempts: 0,
      };
      challenges.set(email, challenge);
      try {
        await sendEmail({ to: email, code });
      } catch (error) {
        if (challenges.get(email) === challenge) challenges.delete(email);
        console.error('Could not send verification email:', error.message);
        if (error.code === 'EMAIL_CONFIGURATION') {
          return { status: 503, message: error.message };
        }
        return { status: 502, message: 'Could not send the verification email. Check the API terminal for the provider error, then try again.' };
      }

      return { status: 200, message: 'Verification code sent. Check your email.' };
    },

    verify(emailAddress, providedCode) {
      const email = String(emailAddress || '').trim().toLowerCase();
      const code = String(providedCode || '').trim();
      const challenge = challenges.get(email);
      if (!challenge || challenge.expiresAt <= now()) {
        challenges.delete(email);
        return { status: 400, message: 'Your verification code expired or was not requested. Request a new code.' };
      }
      if (!/^\d{6}$/.test(code)) {
        return { status: 400, message: 'Enter the six-digit verification code.' };
      }

      challenge.attempts += 1;
      const suppliedHash = hashCode(email, code);
      const valid = timingSafeEqual(challenge.codeHash, suppliedHash);
      if (!valid) {
        if (challenge.attempts >= MAX_ATTEMPTS) challenges.delete(email);
        return {
          status: 400,
          message: challenge.attempts >= MAX_ATTEMPTS
            ? 'Too many incorrect attempts. Request a new code.'
            : 'That code is not correct. Please try again.',
        };
      }

      challenges.delete(email);
      verifiedEmails.set(email, now() + OTP_LIFETIME_MS);
      return { status: 200, message: 'Email verified.' };
    },

    consumeVerified(emailAddress) {
      const email = String(emailAddress || '').trim().toLowerCase();
      const expiresAt = verifiedEmails.get(email);
      verifiedEmails.delete(email);
      return Boolean(expiresAt && expiresAt > now());
    },
  };
}

function createMongoOtpService({
  sendEmail,
  collection,
  secret,
  now = Date.now,
  generateCode = () => String(randomInt(0, 1000000)).padStart(6, '0'),
}) {
  const secretText = String(secret || '');
  if (secretText.length < 32) throw new Error('OTP_SECRET must contain at least 32 characters for Vercel deployments.');
  const hashSecret = Buffer.from(secretText);
  const hashCode = (email, code) => createHmac('sha256', hashSecret).update(`${email}:${code}`).digest();

  return {
    async initialize() {
      await Promise.all([
        collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
        collection.createIndex({ verifiedUntil: 1 }, { expireAfterSeconds: 0 }),
      ]);
    },

    async send(emailAddress) {
      const email = String(emailAddress || '').trim().toLowerCase();
      if (!EMAIL_PATTERN.test(email) || email.length > 254) {
        return { status: 400, message: 'Enter a valid email address.' };
      }

      const currentTime = now();
      const code = generateCode();
      const codeHash = hashCode(email, code);
      try {
        await collection.updateOne(
          {
            _id: email,
            $or: [
              { sentAt: { $exists: false } },
              { sentAt: { $lte: new Date(currentTime - RESEND_WAIT_MS) } },
            ],
          },
          {
            $set: {
              codeHash,
              expiresAt: new Date(currentTime + OTP_LIFETIME_MS),
              sentAt: new Date(currentTime),
              attempts: 0,
              state: 'pending',
            },
            $unset: { verifiedUntil: '' },
          },
          { upsert: true },
        );
      } catch (error) {
        if (error.code === 11000) {
          return { status: 429, message: 'Wait a minute before requesting another verification code.' };
        }
        throw error;
      }

      try {
        await sendEmail({ to: email, code });
      } catch (error) {
        await collection.deleteOne({ _id: email, codeHash, state: 'pending' });
        console.error('Could not send verification email:', error.message);
        if (error.code === 'EMAIL_CONFIGURATION') {
          return { status: 503, message: error.message };
        }
        return { status: 502, message: 'Could not send the verification email. Check the API logs for the provider error, then try again.' };
      }

      return { status: 200, message: 'Verification code sent. Check your email.' };
    },

    async verify(emailAddress, providedCode) {
      const email = String(emailAddress || '').trim().toLowerCase();
      const code = String(providedCode || '').trim();
      const currentTime = now();
      const challenge = await collection.findOne({
        _id: email,
        state: 'pending',
        expiresAt: { $gt: new Date(currentTime) },
      });
      if (!challenge) {
        await collection.deleteOne({ _id: email, state: 'pending', expiresAt: { $lte: new Date(currentTime) } });
        return { status: 400, message: 'Your verification code expired or was not requested. Request a new code.' };
      }
      if (!/^\d{6}$/.test(code)) {
        return { status: 400, message: 'Enter the six-digit verification code.' };
      }

      const suppliedHash = hashCode(email, code);
      const valid = timingSafeEqual(asBuffer(challenge.codeHash), suppliedHash);
      if (!valid) {
        const attemptNumber = (challenge.attempts || 0) + 1;
        const update = await collection.updateOne(
          { _id: email, state: 'pending', codeHash: challenge.codeHash },
          { $inc: { attempts: 1 } },
        );
        if (!update.modifiedCount) {
          return { status: 400, message: 'Your verification code expired or was not requested. Request a new code.' };
        }
        if (attemptNumber >= MAX_ATTEMPTS) {
          await collection.deleteOne({ _id: email, state: 'pending', codeHash: challenge.codeHash });
          return { status: 400, message: 'Too many incorrect attempts. Request a new code.' };
        }
        return { status: 400, message: 'That code is not correct. Please try again.' };
      }

      const update = await collection.updateOne(
        { _id: email, state: 'pending', codeHash: challenge.codeHash, expiresAt: { $gt: new Date(currentTime) } },
        {
          $set: { state: 'verified', verifiedUntil: new Date(currentTime + OTP_LIFETIME_MS) },
          $unset: { codeHash: '', expiresAt: '', attempts: '' },
        },
      );
      if (!update.modifiedCount) {
        return { status: 400, message: 'Your verification code expired or was not requested. Request a new code.' };
      }
      return { status: 200, message: 'Email verified.' };
    },

    async consumeVerified(emailAddress) {
      const email = String(emailAddress || '').trim().toLowerCase();
      const currentTime = now();
      const result = await collection.updateOne(
        { _id: email, state: 'verified', verifiedUntil: { $gt: new Date(currentTime) } },
        { $unset: { state: '', verifiedUntil: '' } },
      );
      return result.modifiedCount === 1;
    },
  };
}

module.exports = { createMongoOtpService, createOtpService };

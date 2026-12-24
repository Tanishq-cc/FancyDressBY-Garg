'use strict';

const { createHmac, randomBytes, randomInt, timingSafeEqual } = require('node:crypto');

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const OTP_LIFETIME_MS = 10 * 60 * 1000;
const RESEND_WAIT_MS = 60 * 1000;
const MAX_ATTEMPTS = 5;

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

module.exports = { createOtpService };

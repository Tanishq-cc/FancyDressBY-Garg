'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { MongoClient } = require('mongodb');
const { createAdminSessions } = require('./admin-sessions');
const { createCustomerSessions, hashCustomerPassword, verifyCustomerPassword } = require('./customer-auth');
const { createMongoStore } = require('./mongo-store');
const { createSmtpEmailSender } = require('./email-service');
const { createOtpService } = require('./otp-service');

const PORT = Number(process.env.API_PORT || process.env.PORT || 3001);
const MAX_BODY_BYTES = 12 * 1024 * 1024;
const buildDirectory = path.join(__dirname, '..', 'build');
const mongoUri = process.env.MONGODB_URI;
const databaseName = process.env.MONGODB_DB || 'house_of_garg';
const defaultAdminSessions = createAdminSessions({
  email: process.env.ADMIN_EMAIL,
  password: process.env.ADMIN_PASSWORD,
  secure: process.env.NODE_ENV === 'production',
});
const defaultCustomerSessions = createCustomerSessions({ secure: process.env.NODE_ENV === 'production' });

const otpService = createOtpService({ sendEmail: createSmtpEmailSender() });
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BULK_STATUSES = ['Pending', 'Under Review', 'Quotation Sent', 'Confirmed', 'Processing', 'Completed', 'Rejected'];

function isDateInput(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10) === value;
}

function sanitizeSizeProfile(body) {
  const name = String(body.name || '').trim();
  const numericFields = ['age', 'height', 'chest', 'waist', 'shoulder'];
  const values = Object.fromEntries(numericFields.map((field) => [field, Number(body[field])]));
  if (!name || name.length > 80 || numericFields.some((field) =>
    !Number.isFinite(values[field]) || values[field] <= 0 || values[field] > 300)
  ) return null;
  const shoeSize = String(body.shoeSize || '').trim();
  const notes = String(body.notes || '').trim();
  if (shoeSize.length > 30 || notes.length > 1000) return null;
  return { name, ...values, shoeSize, notes };
}

function sanitizeBulkRequirements(requirements) {
  if (!Array.isArray(requirements) || requirements.length < 1 || requirements.length > 50) return null;
  const sanitized = requirements.map((requirement) => {
    const costumeName = String(requirement.costumeName || '').trim();
    const quantity = Number(requirement.quantity);
    const ageGroup = String(requirement.ageGroup || '').trim();
    const preferredSizes = String(requirement.preferredSizes || '').trim();
    const mode = requirement.mode === 'buy' ? 'buy' : requirement.mode === 'rent' ? 'rent' : null;
    const quotedUnitPrice = requirement.quotedUnitPrice === undefined ? 0 : Number(requirement.quotedUnitPrice);
    if (!costumeName || costumeName.length > 120 || !Number.isInteger(quantity) || quantity < 1 || quantity > 1000
      || ageGroup.length > 80 || preferredSizes.length > 250 || !mode
      || !Number.isFinite(quotedUnitPrice) || quotedUnitPrice < 0 || quotedUnitPrice > 10000000) return null;
    return {
      id: String(requirement.id || randomUUID()),
      costumeName,
      quantity,
      ageGroup,
      preferredSizes,
      mode,
      quotedUnitPrice,
    };
  });
  return sanitized.every(Boolean) ? sanitized : null;
}

function publicCustomer(customer) {
  if (!customer) return null;
  const { _id, passwordHash, ...safeCustomer } = customer;
  return safeCustomer;
}

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    let body = '';
    request.on('data', (chunk) => {
      body += chunk;
      if (Buffer.byteLength(body) > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Request body is too large.'), { status: 413 }));
        request.destroy();
      }
    });
    request.on('end', () => {
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(Object.assign(new Error('Request body must be valid JSON.'), { status: 400 }));
      }
    });
    request.on('error', reject);
  });
}

function respondJson(response, status, payload, headers = {}) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  response.end(JSON.stringify(payload));
}

function todayInput() {
  const today = new Date();
  return todayInputFor(today);
}

function todayInputFor(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function rentalDayCount(startDate, endDate) {
  const [startYear, startMonth, startDay] = startDate.split('-').map(Number);
  const [endYear, endMonth, endDay] = endDate.split('-').map(Number);
  const days = (Date.UTC(endYear, endMonth - 1, endDay) - Date.UTC(startYear, startMonth - 1, startDay)) / 86400000;
  return Math.max(1, days);
}

function rentalAvailabilityEnd(booking, today) {
  if (['Returned', 'Damaged'].includes(booking.returnStatus) && booking.returnedAt) {
    const availableDate = new Date(`${booking.returnedAt}T12:00:00`);
    availableDate.setDate(availableDate.getDate() + 1);
    return todayInputFor(availableDate);
  }
  if (booking.returnStatus === 'Out' && booking.endDate <= today) return '9999-12-31';
  return booking.endDate;
}

function getAvailableQuantity(dress, bookings, mode, startDate, endDate, today) {
  const active = bookings.filter((booking) =>
    String(booking.dressId) === String(dress.id) && !['Cancelled', 'Rejected'].includes(booking.status));
  const purchases = active.filter((booking) => booking.mode === 'buy').reduce((total, booking) => total + booking.quantity, 0);
  const rentals = active.filter((booking) => booking.mode === 'rent');
  let reservedForRent = 0;
  if (mode === 'rent') {
    reservedForRent = rentals
      .filter((booking) => booking.startDate < endDate && rentalAvailabilityEnd(booking, today) > startDate)
      .reduce((total, booking) => total + booking.quantity, 0);
  } else {
    reservedForRent = rentals.reduce((maxReserved, booking) => {
      const reservedAtStart = rentals
        .filter((rental) => rental.startDate <= booking.startDate && rentalAvailabilityEnd(rental, today) > booking.startDate)
        .reduce((total, rental) => total + rental.quantity, 0);
      return Math.max(maxReserved, reservedAtStart);
    }, 0);
  }
  return Math.max(0, dress.stock - purchases - reservedForRent);
}

async function saveNewBooking(store, requestBody, bookingSource, { customerId } = {}) {
  const mode = requestBody.mode === 'buy' ? 'buy' : requestBody.mode === 'rent' ? 'rent' : null;
  const quantity = Number(requestBody.quantity);
  const customerName = String(requestBody.customerName || '').trim();
  const customerPhone = String(requestBody.customerPhone || '').trim();
  const customerEmail = String(requestBody.customerEmail || '').trim().toLowerCase();
  const customerAddress = String(requestBody.customerAddress || '').trim();
  if (!mode || !Number.isInteger(quantity) || quantity < 1 || !customerName || !customerPhone
    || (bookingSource === 'Online' && (!customerEmail || !customerAddress))) {
    return { status: 400, message: 'Enter valid booking and customer details.' };
  }

  const catalog = await store.getCatalog();
  if (!catalog.initialized) return { status: 503, message: 'The store database is not initialized. Sign in as admin to connect the store first.' };
  const dress = catalog.dresses.find((item) => String(item.id) === String(requestBody.dressId));
  if (!dress) return { status: 404, message: 'This costume is no longer available.' };
  if (mode === 'buy' && dress.isSellable === false) return { status: 409, message: 'This costume is not available for purchase.' };

  const startDate = mode === 'rent' ? String(requestBody.startDate || '') : null;
  const endDate = mode === 'rent' ? String(requestBody.endDate || '') : null;
  const today = todayInput();
  if (mode === 'rent' && (!isDateInput(startDate) || !isDateInput(endDate)
    || startDate < today || endDate <= startDate)) {
    return { status: 400, message: 'Choose a valid rental start date and return date.' };
  }
  if (mode === 'rent' && rentalDayCount(startDate, endDate) > 365) {
    return { status: 400, message: 'Rental periods cannot exceed 365 days.' };
  }
  if (getAvailableQuantity(dress, catalog.bookings, mode, startDate, endDate, today) < quantity) {
    return { status: 409, message: 'Not enough pieces are available for those dates.' };
  }

  let sizeProfile = null;
  if (requestBody.sizeProfileId) {
    if (bookingSource !== 'Online' || !customerId || typeof store.getCustomerSizeProfile !== 'function') {
      return { status: 401, message: 'Sign in to use a saved size profile.' };
    }
    sizeProfile = await store.getCustomerSizeProfile(customerId, requestBody.sizeProfileId);
    if (!sizeProfile) return { status: 404, message: 'Saved size profile not found for this account.' };
  }

  const rentalDays = mode === 'rent' ? rentalDayCount(startDate, endDate) : 0;
  const dailyRate = mode === 'rent' ? dress.price : 0;
  const rentTotal = dailyRate * rentalDays * quantity;
  const depositAmount = mode === 'rent' ? dailyRate * quantity : 0;
  const booking = {
    id: randomUUID(),
    dressId: dress.id,
    dressName: dress.name,
    mode,
    quantity,
    startDate,
    endDate,
    rentalDays,
    dailyRate,
    rentTotal,
    depositAmount,
    depositRefunded: false,
    returnStatus: mode === 'rent' ? bookingSource === 'Online' ? 'Pending' : 'Out' : null,
    total: mode === 'rent' ? rentTotal + depositAmount : dress.buyPrice * quantity,
    customerName,
    customerPhone,
    customerEmail,
    customerAddress,
    bookingSource,
    status: mode === 'rent' && bookingSource === 'Online' ? 'Pending' : 'Confirmed',
    ...(sizeProfile ? { sizeProfileSnapshot: sizeProfile } : {}),
    createdAt: today,
  };
  if (typeof store.reserveBooking !== 'function') {
    return { status: 503, message: 'Inventory-safe booking is unavailable. Check the MongoDB transaction configuration.' };
  }
  const saved = await store.reserveBooking(booking, (currentDress, currentBookings) =>
    getAvailableQuantity(currentDress, currentBookings, mode, startDate, endDate, today) >= quantity);
  if (!saved.available) return { status: 409, message: 'Not enough pieces are available for those dates.' };
  return { status: 201, booking: saved.booking, customer: saved.customer };
}

function updatedReturnRecord(booking) {
  const returnedAt = todayInput();
  const bookedDays = booking.rentalDays || rentalDayCount(booking.startDate, booking.endDate);
  const finalRentalDays = Math.max(bookedDays, rentalDayCount(booking.startDate, returnedAt));
  const lateDays = finalRentalDays - bookedDays;
  const dailyRate = booking.dailyRate || Math.round((booking.rentTotal || booking.total) / (bookedDays * booking.quantity));
  const refundAmount = booking.depositAmount || 0;
  return {
    ...booking,
    returnStatus: 'Returned',
    returnedAt,
    finalRentalDays,
    lateDays,
    lateRentCharge: lateDays * dailyRate * booking.quantity,
    depositRefunded: refundAmount > 0,
    depositRefundedAt: refundAmount > 0 ? returnedAt : null,
  };
}

function cancelledRecord(booking, cancelledBy) {
  const cancelledAt = todayInput();
  const depositAmount = booking.mode === 'rent' ? booking.depositAmount || 0 : 0;
  return {
    ...booking,
    status: 'Cancelled',
    cancelledAt,
    cancelledBy,
    depositRefunded: depositAmount > 0 || booking.depositRefunded,
    depositRefundedAt: depositAmount > 0 ? cancelledAt : booking.depositRefundedAt,
    returnStatus: booking.mode === 'rent' ? 'Cancelled' : booking.returnStatus,
  };
}

function createServer(store, {
  otp = otpService,
  adminSessions = defaultAdminSessions,
  customerSessions = defaultCustomerSessions,
  emailSender = createSmtpEmailSender(),
} = {}) {
  const loginAttempts = new Map();
  const server = http.createServer(async (request, response) => {
    let requestUrl;
    try {
      requestUrl = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
      const pathname = requestUrl.pathname;

      if (pathname === '/api/auth/send-otp' || pathname === '/api/auth/verify-otp') {
        if (request.method !== 'POST') {
          respondJson(response, 405, { message: 'Method not allowed.' });
          return;
        }
        const body = await readJsonBody(request);
        const result = pathname.endsWith('send-otp')
          ? await otp.send(body.email)
          : await otp.verify(body.email, body.code);
        respondJson(response, result.status, { message: result.message });
        return;
      }

      if (pathname === '/api/auth/customer/register' && request.method === 'POST') {
        const body = await readJsonBody(request);
        const name = String(body.name || '').trim();
        const email = String(body.email || '').trim().toLowerCase();
        const password = String(body.password || '');
        if (!name || !EMAIL_PATTERN.test(email) || password.length < 6 || password.length > 128) {
          respondJson(response, 400, { message: 'Enter your name, a valid email, and a password of at least 6 characters.' });
          return;
        }
        if ((await store.getCustomerByEmail(email))?.passwordHash) {
          respondJson(response, 409, { message: 'An account already exists for this email. Please log in.' });
          return;
        }
        if (!await otp.consumeVerified(email)) {
          respondJson(response, 403, { message: 'Verify this email address before creating the account.' });
          return;
        }

        const passwordHash = await hashCustomerPassword(password);
        let customer;
        try {
          customer = await store.registerCustomerAccount({ name, email, passwordHash, joined: todayInput() });
        } catch (error) {
          if (error.code === 11000) {
            respondJson(response, 409, { message: 'An account already exists for this email. Please log in.' });
            return;
          }
          throw error;
        }
        if (!customer) {
          respondJson(response, 409, { message: 'An account already exists for this email. Please log in.' });
          return;
        }
        respondJson(response, 201, { customer: publicCustomer(customer) }, {
          'Set-Cookie': await customerSessions.createSession(customer._id),
        });
        return;
      }

      if (pathname === '/api/auth/customer/login' && request.method === 'POST') {
        const clientAddress = `customer:${request.socket.remoteAddress || 'unknown'}`;
        const attempt = loginAttempts.get(clientAddress);
        if (attempt && attempt.expiresAt > Date.now() && attempt.count >= 8) {
          respondJson(response, 429, { message: 'Too many sign-in attempts. Try again later.' });
          return;
        }
        const body = await readJsonBody(request);
        const email = String(body.email || '').trim().toLowerCase();
        const password = String(body.password || '');
        if (!EMAIL_PATTERN.test(email) || password.length < 6 || password.length > 128) {
          respondJson(response, 401, { message: 'Email or password is incorrect. Sign up first if you do not have an account.' });
          return;
        }
        const customer = await store.getCustomerByEmail(email);
        const valid = customer?.passwordHash && await verifyCustomerPassword(password, customer.passwordHash);
        if (!valid) {
          const current = attempt && attempt.expiresAt > Date.now() ? attempt : { count: 0, expiresAt: Date.now() + 15 * 60 * 1000 };
          current.count += 1;
          loginAttempts.set(clientAddress, current);
          respondJson(response, 401, { message: 'Email or password is incorrect. Sign up first if you do not have an account.' });
          return;
        }
        loginAttempts.delete(clientAddress);
        respondJson(response, 200, { customer: publicCustomer(customer) }, {
          'Set-Cookie': await customerSessions.createSession(customer._id),
        });
        return;
      }

      if (pathname === '/api/auth/customer/session' && request.method === 'GET') {
        const session = await customerSessions.getSession(request);
        const customer = session ? await store.getCustomerById(session.customerId) : null;
        respondJson(response, customer ? 200 : 401, customer
          ? { customer: publicCustomer(customer) }
          : { message: 'Customer session expired.' });
        return;
      }

      if (pathname === '/api/auth/customer/logout' && request.method === 'POST') {
        respondJson(response, 200, { message: 'Signed out.' }, { 'Set-Cookie': await customerSessions.clearSession(request) });
        return;
      }

      if (pathname === '/api/auth/customer/profile' && request.method === 'PUT') {
        const session = await customerSessions.getSession(request);
        if (!session) {
          respondJson(response, 401, { message: 'Customer sign-in is required.' });
          return;
        }
        const body = await readJsonBody(request);
        const name = String(body.name || '').trim();
        const email = String(body.email || '').trim().toLowerCase();
        if (!name || !EMAIL_PATTERN.test(email)) {
          respondJson(response, 400, { message: 'Enter a name and a valid email address.' });
          return;
        }
        const existing = await store.getCustomerByEmail(email);
        if (existing && String(existing._id) !== String(session.customerId)) {
          respondJson(response, 409, { message: 'That email address is already associated with another account.' });
          return;
        }
        let customer;
        try {
          customer = await store.updateCustomerProfile(session.customerId, {
            name,
            email,
            phone: String(body.phone || '').trim(),
            address: String(body.address || '').trim(),
          });
        } catch (error) {
          if (error.code === 11000) {
            respondJson(response, 409, { message: 'That email address is already associated with another account.' });
            return;
          }
          throw error;
        }
        if (!customer) {
          respondJson(response, 401, { message: 'Customer account could not be found. Please sign in again.' });
          return;
        }
        respondJson(response, 200, { customer: publicCustomer(customer) });
        return;
      }

      if (pathname === '/api/customer/size-profiles') {
        const session = await customerSessions.getSession(request);
        if (!session) {
          respondJson(response, 401, { message: 'Customer sign-in is required.' });
          return;
        }
        if (request.method === 'GET') {
          respondJson(response, 200, { profiles: await store.getCustomerSizeProfiles(session.customerId) });
          return;
        }
        if (request.method === 'POST') {
          const profile = sanitizeSizeProfile(await readJsonBody(request));
          if (!profile) {
            respondJson(response, 400, { message: 'Enter a profile name and valid age and measurements.' });
            return;
          }
          const now = new Date().toISOString();
          const saved = await store.saveCustomerSizeProfile(session.customerId, {
            id: randomUUID(),
            ...profile,
            createdAt: now,
            updatedAt: now,
          });
          respondJson(response, 201, { profile: saved });
          return;
        }
        respondJson(response, 405, { message: 'Method not allowed.' });
        return;
      }

      const customerSizeProfileMatch = pathname.match(/^\/api\/customer\/size-profiles\/([^/]+)$/);
      if (customerSizeProfileMatch && ['PUT', 'DELETE'].includes(request.method)) {
        const session = await customerSessions.getSession(request);
        if (!session) {
          respondJson(response, 401, { message: 'Customer sign-in is required.' });
          return;
        }
        const id = decodeURIComponent(customerSizeProfileMatch[1]);
        if (request.method === 'DELETE') {
          const deleted = await store.deleteCustomerSizeProfile(session.customerId, id);
          respondJson(response, deleted ? 200 : 404, deleted
            ? { message: 'Size profile deleted.' }
            : { message: 'Size profile not found for this account.' });
          return;
        }
        const profile = sanitizeSizeProfile(await readJsonBody(request));
        if (!profile) {
          respondJson(response, 400, { message: 'Enter a profile name and valid age and measurements.' });
          return;
        }
        const saved = await store.updateCustomerSizeProfile(session.customerId, {
          id,
          ...profile,
          updatedAt: new Date().toISOString(),
        });
        respondJson(response, saved ? 200 : 404, saved
          ? { profile: saved }
          : { message: 'Size profile not found for this account.' });
        return;
      }

      if (pathname === '/api/bulk-enquiries' && request.method === 'POST') {
        const body = await readJsonBody(request);
        const requirements = sanitizeBulkRequirements(body.requirements);
        const schoolName = String(body.schoolName || '').trim();
        const contactName = String(body.contactName || '').trim();
        const phone = String(body.phone || '').trim();
        const email = String(body.email || '').trim().toLowerCase();
        const eventName = String(body.eventName || '').trim();
        const eventDate = String(body.eventDate || '');
        const fulfillment = body.fulfillment === 'delivery' ? 'delivery' : body.fulfillment === 'pickup' ? 'pickup' : '';
        const participants = Number(body.participants);
        const additionalInstructions = String(body.additionalInstructions || '').trim();
        if (!schoolName || schoolName.length > 150 || !contactName || contactName.length > 120
          || phone.length < 7 || phone.length > 30 || !EMAIL_PATTERN.test(email)
          || !eventName || eventName.length > 150 || !isDateInput(eventDate) || eventDate < todayInput()
          || !fulfillment || !Number.isInteger(participants) || participants < 1 || participants > 10000
          || additionalInstructions.length > 2000 || !requirements) {
          respondJson(response, 400, { message: 'Complete the organisation, contact, event, participant, and costume requirement details.' });
          return;
        }
        const now = new Date().toISOString();
        const enquiry = await store.createBulkEnquiry({
          id: randomUUID(),
          schoolName,
          contactName,
          phone,
          email,
          eventName,
          eventDate,
          fulfillment,
          participants,
          requirements,
          additionalInstructions,
          status: 'Pending',
          quotation: null,
          createdAt: now,
          updatedAt: now,
        });
        respondJson(response, 201, {
          id: enquiry.id,
          status: enquiry.status,
          message: 'Your group enquiry was submitted successfully.',
        });
        return;
      }

      const publicEnquiryMatch = pathname.match(/^\/api\/bulk-enquiries\/([^/]+)$/);
      if (publicEnquiryMatch && request.method === 'GET') {
        const enquiry = await store.getPublicBulkEnquiry(
          decodeURIComponent(publicEnquiryMatch[1]),
          requestUrl.searchParams.get('email'),
        );
        respondJson(response, enquiry ? 200 : 404, enquiry || { message: 'No enquiry matched that ID and email address.' });
        return;
      }

      if (pathname === '/api/auth/admin/login' && request.method === 'POST') {
        if (!adminSessions.isConfigured) {
          respondJson(response, 503, { message: 'Set ADMIN_EMAIL and an ADMIN_PASSWORD of at least 12 characters in .env.' });
          return;
        }
        const clientAddress = request.socket.remoteAddress || 'unknown';
        const attempt = loginAttempts.get(clientAddress);
        if (attempt && attempt.expiresAt > Date.now() && attempt.count >= 8) {
          respondJson(response, 429, { message: 'Too many sign-in attempts. Try again later.' });
          return;
        }
        const body = await readJsonBody(request);
        if (!adminSessions.authenticate(body.email, body.password)) {
          const current = attempt && attempt.expiresAt > Date.now() ? attempt : { count: 0, expiresAt: Date.now() + 15 * 60 * 1000 };
          current.count += 1;
          loginAttempts.set(clientAddress, current);
          respondJson(response, 401, { message: 'Email or password is incorrect.' });
          return;
        }
        loginAttempts.delete(clientAddress);
        const session = await adminSessions.createSession();
        respondJson(response, 200, { admin: session.admin }, { 'Set-Cookie': session.cookie });
        return;
      }

      if (pathname === '/api/auth/admin/session' && request.method === 'GET') {
        const admin = await adminSessions.getSession(request);
        respondJson(response, admin ? 200 : 401, admin ? { admin } : { message: 'Admin session expired.' });
        return;
      }

      if (pathname === '/api/auth/admin/logout' && request.method === 'POST') {
        respondJson(response, 200, { message: 'Signed out.' }, { 'Set-Cookie': await adminSessions.clearSession(request) });
        return;
      }

      if (pathname === '/api/catalog' && request.method === 'GET') {
        respondJson(response, 200, await store.getCatalog());
        return;
      }

      if (pathname === '/api/admin/dashboard' && request.method === 'GET') {
        if (!await adminSessions.getSession(request)) {
          respondJson(response, 401, { message: 'Admin sign-in is required.' });
          return;
        }
        respondJson(response, 200, await store.getDashboard());
        return;
      }

      if (pathname === '/api/admin/bulk-enquiries' && request.method === 'GET') {
        if (!await adminSessions.getSession(request)) {
          respondJson(response, 401, { message: 'Admin sign-in is required.' });
          return;
        }
        respondJson(response, 200, { enquiries: await store.getBulkEnquiries() });
        return;
      }

      const sendBulkQuotationMatch = pathname.match(/^\/api\/admin\/bulk-enquiries\/([^/]+)\/send-quotation$/);
      if (sendBulkQuotationMatch && request.method === 'POST') {
        if (!await adminSessions.getSession(request)) {
          respondJson(response, 401, { message: 'Admin sign-in is required.' });
          return;
        }
        const id = decodeURIComponent(sendBulkQuotationMatch[1]);
        const enquiry = await store.getBulkEnquiry(id);
        if (!enquiry) {
          respondJson(response, 404, { message: 'Group enquiry not found.' });
          return;
        }
        if (enquiry.status !== 'Quotation Sent' || !enquiry.quotation) {
          respondJson(response, 409, { message: 'Save the quotation and set its status to Quotation Sent before emailing it.' });
          return;
        }
        const currency = (amount) => `₹${Number(amount || 0).toLocaleString('en-IN')}`;
        const lines = enquiry.requirements.map((requirement) =>
          `${requirement.quantity} × ${requirement.costumeName} (${requirement.mode}, ${currency(requirement.quotedUnitPrice)} each)`);
        const quoteText = [
          `Hello ${enquiry.contactName},`,
          '',
          `Here is the House of Garg quotation for ${enquiry.eventName} on ${enquiry.eventDate}.`,
          `Organisation: ${enquiry.schoolName}`,
          '',
          'Costume requirements:',
          ...lines.map((line) => `- ${line}`),
          '',
          `Subtotal: ${currency(enquiry.quotation.subtotal)}`,
          `Bulk discount: ${currency(enquiry.quotation.discount)}`,
          `Delivery: ${currency(enquiry.quotation.deliveryCharge)}`,
          `Quotation total: ${currency(enquiry.quotation.total)}`,
          `Advance recorded: ${currency(enquiry.quotation.advancePaid)}`,
          `Remaining balance: ${currency(enquiry.quotation.balance)}`,
          '',
          `Enquiry reference: ${enquiry.id}`,
          'Please contact House of Garg to confirm any changes or payment arrangements.',
        ].join('\n');
        try {
          await emailSender({
            to: enquiry.email,
            subject: `House of Garg quotation · ${enquiry.eventName}`,
            text: quoteText,
          });
        } catch (error) {
          if (error.code === 'EMAIL_CONFIGURATION') {
            respondJson(response, 503, { message: error.message });
            return;
          }
          throw error;
        }
        const saved = await store.updateBulkEnquiry(id, {
          quotation: { ...enquiry.quotation, sentAt: new Date().toISOString() },
          updatedAt: new Date().toISOString(),
        });
        respondJson(response, 200, { enquiry: saved, message: 'Quotation emailed to the contact.' });
        return;
      }

      const adminBulkEnquiryMatch = pathname.match(/^\/api\/admin\/bulk-enquiries\/([^/]+)$/);
      if (adminBulkEnquiryMatch && request.method === 'PATCH') {
        if (!await adminSessions.getSession(request)) {
          respondJson(response, 401, { message: 'Admin sign-in is required.' });
          return;
        }
        const id = decodeURIComponent(adminBulkEnquiryMatch[1]);
        const enquiry = await store.getBulkEnquiry(id);
        if (!enquiry) {
          respondJson(response, 404, { message: 'Group enquiry not found.' });
          return;
        }
        const body = await readJsonBody(request);
        const requirements = body.requirements === undefined
          ? enquiry.requirements
          : sanitizeBulkRequirements(body.requirements);
        const status = body.status === undefined ? enquiry.status : String(body.status);
        if (!requirements || !BULK_STATUSES.includes(status) || enquiry.status === 'Completed') {
          respondJson(response, 400, { message: 'This enquiry update is invalid or the enquiry is already completed.' });
          return;
        }
        const previousQuote = enquiry.quotation || {};
        const discount = body.discount === undefined ? Number(previousQuote.discount || 0) : Number(body.discount);
        const deliveryCharge = body.deliveryCharge === undefined
          ? Number(previousQuote.deliveryCharge || 0)
          : Number(body.deliveryCharge);
        const subtotal = requirements.reduce((total, line) => total + line.quantity * line.quotedUnitPrice, 0);
        if (!Number.isFinite(discount) || !Number.isFinite(deliveryCharge)
          || discount < 0 || deliveryCharge < 0 || discount > subtotal) {
          respondJson(response, 400, { message: 'Enter valid quotation prices, discount, and delivery charge.' });
          return;
        }
        const total = subtotal - discount + deliveryCharge;
        const advancePaid = body.advancePaid === undefined
          ? Math.min(Number(previousQuote.advancePaid || 0), total)
          : Number(body.advancePaid);
        if (!Number.isFinite(advancePaid) || advancePaid < 0 || advancePaid > total) {
          respondJson(response, 400, { message: 'Advance payment must be between zero and the quoted total.' });
          return;
        }
        const saved = await store.updateBulkEnquiry(id, {
          requirements,
          status,
          quotation: {
            subtotal,
            discount,
            deliveryCharge,
            total,
            advancePaid,
            balance: total - advancePaid,
          },
          updatedAt: new Date().toISOString(),
        });
        respondJson(response, 200, { enquiry: saved });
        return;
      }

      const adminBulkConvertMatch = pathname.match(/^\/api\/admin\/bulk-enquiries\/([^/]+)\/convert$/);
      if (adminBulkConvertMatch && request.method === 'POST') {
        if (!await adminSessions.getSession(request)) {
          respondJson(response, 401, { message: 'Admin sign-in is required.' });
          return;
        }
        const id = decodeURIComponent(adminBulkConvertMatch[1]);
        const enquiry = await store.getBulkEnquiry(id);
        if (!enquiry) {
          respondJson(response, 404, { message: 'Group enquiry not found.' });
          return;
        }
        if (enquiry.status !== 'Confirmed' || !isDateInput(enquiry.eventDate) || enquiry.eventDate < todayInput()) {
          respondJson(response, 409, { message: 'Confirm the quotation and use a future event date before converting this enquiry.' });
          return;
        }
        const dashboard = await store.getDashboard();
        const bookingRecords = [];
        const quoteRequirements = enquiry.requirements;
        const quotedSubtotal = Number(enquiry.quotation?.subtotal)
          || quoteRequirements.reduce((sum, requirement) => sum + requirement.quantity * requirement.quotedUnitPrice, 0);
        const quotedDiscount = Number(enquiry.quotation?.discount || 0);
        const quotedDelivery = Number(enquiry.quotation?.deliveryCharge || 0);
        let assignedDiscount = 0;
        let assignedDelivery = 0;
        for (const [index, requirement] of quoteRequirements.entries()) {
          const dress = dashboard.dresses.find((item) =>
            String(item.name).trim().toLowerCase() === requirement.costumeName.trim().toLowerCase());
          if (!dress) {
            respondJson(response, 409, { message: `Costume "${requirement.costumeName}" is not in the current inventory.` });
            return;
          }
          const rent = requirement.mode === 'rent';
          const eventEnd = rent ? new Date(`${enquiry.eventDate}T12:00:00`) : null;
          if (eventEnd) eventEnd.setDate(eventEnd.getDate() + 1);
          const endDate = eventEnd ? todayInputFor(eventEnd) : null;
          const rate = requirement.quotedUnitPrice;
          const lineSubtotal = rate * requirement.quantity;
          const isLastLine = index === quoteRequirements.length - 1;
          const discountShare = isLastLine
            ? quotedDiscount - assignedDiscount
            : quotedSubtotal ? quotedDiscount * lineSubtotal / quotedSubtotal : 0;
          const deliveryShare = isLastLine
            ? quotedDelivery - assignedDelivery
            : quotedSubtotal ? quotedDelivery * lineSubtotal / quotedSubtotal : 0;
          assignedDiscount += discountShare;
          assignedDelivery += deliveryShare;
          const lineTotal = lineSubtotal - discountShare + deliveryShare;
          const now = todayInput();
          bookingRecords.push({
            id: randomUUID(),
            dressId: dress.id,
            dressName: dress.name,
            mode: requirement.mode,
            quantity: requirement.quantity,
            startDate: rent ? enquiry.eventDate : null,
            endDate,
            rentalDays: rent ? 1 : 0,
            dailyRate: rent ? rate : 0,
            rentTotal: rent ? lineSubtotal : 0,
            depositAmount: 0,
            depositRefunded: false,
            returnStatus: rent ? 'Out' : null,
            total: lineTotal,
            bulkDiscountAllocated: discountShare,
            bulkDeliveryAllocated: deliveryShare,
            customerName: enquiry.contactName,
            customerPhone: enquiry.phone,
            customerEmail: enquiry.email,
            customerAddress: '',
            bookingSource: 'School bulk',
            status: 'Confirmed',
            bulkEnquiryId: enquiry.id,
            createdAt: now,
          });
        }
        const converted = await store.convertBulkEnquiry(id, bookingRecords, (dress, existingBookings, booking) =>
          getAvailableQuantity(
            dress,
            existingBookings,
            booking.mode,
            booking.startDate,
            booking.endDate,
            todayInput(),
          ) >= booking.quantity);
        if (!converted.converted) {
          respondJson(response, converted.notFound ? 404 : 409, {
            message: converted.notFound ? 'Group enquiry not found.' : 'Inventory is no longer available for one or more requested costumes.',
          });
          return;
        }
        respondJson(response, 200, { bookings: converted.bookings, message: 'Group enquiry converted to bookings.' });
        return;
      }

      if (pathname === '/api/admin/bootstrap' && request.method === 'POST') {
        if (!await adminSessions.getSession(request)) {
          respondJson(response, 401, { message: 'Admin sign-in is required.' });
          return;
        }
        const body = await readJsonBody(request);
        if (!Array.isArray(body.dresses) || !Array.isArray(body.bookings) || !Array.isArray(body.users)) {
          respondJson(response, 400, { message: 'Initial store data must include costumes, bookings, and customers.' });
          return;
        }
        await store.bootstrap(body);
        respondJson(response, 200, await store.getDashboard());
        return;
      }

      const adminCostumeMatch = pathname.match(/^\/api\/admin\/costumes\/([^/]+)$/);
      if (pathname === '/api/admin/costumes' && request.method === 'POST') {
        if (!await adminSessions.getSession(request)) {
          respondJson(response, 401, { message: 'Admin sign-in is required.' });
          return;
        }
        const body = await readJsonBody(request);
        if (body.id === undefined || !body.name || !body.image) {
          respondJson(response, 400, { message: 'Costume ID, name, and image are required.' });
          return;
        }
        respondJson(response, 201, { dress: await store.saveCostume(body) });
        return;
      }
      if (adminCostumeMatch && ['PUT', 'DELETE'].includes(request.method)) {
        if (!await adminSessions.getSession(request)) {
          respondJson(response, 401, { message: 'Admin sign-in is required.' });
          return;
        }
        const idText = decodeURIComponent(adminCostumeMatch[1]);
        const id = /^\d+$/.test(idText) ? Number(idText) : idText;
        if (request.method === 'DELETE') {
          const deleted = await store.deleteCostume(id);
          respondJson(response, deleted ? 200 : 404, deleted ? { message: 'Costume deleted.' } : { message: 'Costume not found.' });
          return;
        }
        const body = await readJsonBody(request);
        if (String(body.id) !== String(id)) {
          respondJson(response, 400, { message: 'Costume ID does not match the request.' });
          return;
        }
        respondJson(response, 200, { dress: await store.saveCostume(body) });
        return;
      }

      const adminCustomerMatch = pathname.match(/^\/api\/admin\/customers\/([^/]+)$/);
      if (adminCustomerMatch && request.method === 'DELETE') {
        if (!await adminSessions.getSession(request)) {
          respondJson(response, 401, { message: 'Admin sign-in is required.' });
          return;
        }
        const identifier = decodeURIComponent(adminCustomerMatch[1]);
        const deletedCustomerId = await store.deleteCustomer(identifier);
        if (!deletedCustomerId) {
          respondJson(response, 404, { message: 'Customer not found.' });
          return;
        }
        await customerSessions.revokeCustomer(deletedCustomerId);
        respondJson(response, 200, {
          message: 'Customer and booking history deleted.',
          dashboard: await store.getDashboard(),
        });
        return;
      }

      if (pathname === '/api/admin/bookings' && request.method === 'POST') {
        if (!await adminSessions.getSession(request)) {
          respondJson(response, 401, { message: 'Admin sign-in is required.' });
          return;
        }
        const result = await saveNewBooking(store, await readJsonBody(request), 'In-store');
        respondJson(response, result.status, result);
        return;
      }

      const adminBookingMatch = pathname.match(/^\/api\/admin\/bookings\/([^/]+)$/);
      if (adminBookingMatch && request.method === 'PATCH') {
        if (!await adminSessions.getSession(request)) {
          respondJson(response, 401, { message: 'Admin sign-in is required.' });
          return;
        }
        const id = decodeURIComponent(adminBookingMatch[1]);
        const body = await readJsonBody(request);
        const today = todayInput();
        const result = await store.updateBookingWithInventory(id, (booking, dress, bookingRecords) => {
          if (body.action === 'approve' && booking.status === 'Pending' && booking.mode === 'rent') {
            return { ...booking, status: 'Confirmed', returnStatus: 'Out', approvedAt: today };
          }
          if (body.action === 'reject' && booking.status === 'Pending') {
            return {
              ...booking,
              status: 'Rejected',
              returnStatus: booking.mode === 'rent' ? 'Rejected' : booking.returnStatus,
              rejectedAt: today,
            };
          }
          if (body.action === 'return' && booking.mode === 'rent' && booking.returnStatus === 'Out'
            && booking.status === 'Confirmed') {
            return updatedReturnRecord(booking);
          }
          if (body.action === 'damage' && booking.mode === 'rent' && booking.returnStatus === 'Out'
            && booking.status === 'Confirmed') {
            const returned = updatedReturnRecord(booking);
            return {
              booking: {
                ...returned,
                returnStatus: 'Damaged',
                damagedAt: today,
                damageNotes: String(body.notes || '').trim().slice(0, 1000),
              },
              costume: { ...dress, stock: Math.max(0, dress.stock - booking.quantity) },
            };
          }
          if (body.action === 'cancel' && !['Cancelled', 'Rejected'].includes(booking.status)
            && booking.returnStatus !== 'Returned' && booking.returnStatus !== 'Damaged') {
            return cancelledRecord(booking, 'Admin');
          }
          if (['modify', 'extend'].includes(body.action) && booking.mode === 'rent'
            && booking.status !== 'Cancelled' && booking.status !== 'Rejected'
            && booking.returnStatus !== 'Returned' && booking.returnStatus !== 'Damaged') {
            const startDate = body.action === 'extend' ? booking.startDate : String(body.startDate || booking.startDate);
            const endDate = String(body.endDate || booking.endDate);
            const quantity = body.quantity === undefined ? booking.quantity : Number(body.quantity);
            if (!isDateInput(startDate) || !isDateInput(endDate) || startDate < today || endDate <= startDate
              || (body.action === 'extend' && endDate <= booking.endDate)
              || !Number.isInteger(quantity) || quantity < 1 || quantity > dress.stock) return null;
            const otherBookings = bookingRecords.filter((record) => String(record.id) !== String(booking.id));
            if (getAvailableQuantity(dress, otherBookings, 'rent', startDate, endDate, today) < quantity) return null;
            const rentalDays = rentalDayCount(startDate, endDate);
            const dailyRate = booking.dailyRate || dress.price;
            const rentTotal = dailyRate * rentalDays * quantity;
            const depositAmount = dailyRate * quantity;
            return {
              ...booking,
              startDate,
              endDate,
              quantity,
              rentalDays,
              rentTotal,
              depositAmount,
              total: rentTotal + depositAmount,
              updatedAt: today,
            };
          }
          return null;
        });
        if (result.notFound) {
          respondJson(response, 404, { message: 'Booking not found.' });
          return;
        }
        if (!result.updated) {
          respondJson(response, 409, { message: 'This booking cannot be changed in its current state or inventory is unavailable.' });
          return;
        }
        respondJson(response, 200, { booking: result.booking });
        return;
      }

      if (pathname === '/api/bookings' && request.method === 'POST') {
        const session = await customerSessions.getSession(request);
        const result = await saveNewBooking(store, await readJsonBody(request), 'Online', {
          customerId: session?.customerId,
        });
        respondJson(response, result.status, result);
        return;
      }

      const customerCancelMatch = pathname.match(/^\/api\/bookings\/([^/]+)\/cancel$/);
      if (customerCancelMatch && request.method === 'POST') {
        const session = await customerSessions.getSession(request);
        if (!session) {
          respondJson(response, 401, { message: 'Customer sign-in is required.' });
          return;
        }
        const customer = await store.getCustomerById(session.customerId);
        const booking = await store.getBooking(decodeURIComponent(customerCancelMatch[1]));
        const customerEmails = [customer?.email, ...(customer?.previousEmails || [])].filter(Boolean).map((email) => email.toLowerCase());
        if (!booking || booking.bookingSource !== 'Online'
          || !customerEmails.includes(booking.customerEmail?.toLowerCase())) {
          respondJson(response, 404, { message: 'Booking not found for this account.' });
          return;
        }
        if (booking.status === 'Cancelled' || booking.returnStatus === 'Returned'
          || (booking.mode === 'rent' && booking.startDate <= todayInput())) {
          respondJson(response, 409, { message: 'This booking can no longer be cancelled.' });
          return;
        }
        respondJson(response, 200, { booking: await store.saveBooking(cancelledRecord(booking, 'User')) });
        return;
      }

      if (pathname.startsWith('/api/')) {
        respondJson(response, 404, { message: 'API route not found.' });
        return;
      }

      if (request.method !== 'GET' && request.method !== 'HEAD') {
        respondJson(response, 405, { message: 'Method not allowed.' });
        return;
      }

      const requestedPath = decodeURIComponent(pathname);
      const candidatePath = path.resolve(buildDirectory, `.${requestedPath}`);
      const resolvedPath = candidatePath.startsWith(`${buildDirectory}${path.sep}`) ? candidatePath : path.join(buildDirectory, 'index.html');
      const filePath = fs.existsSync(resolvedPath) && fs.statSync(resolvedPath).isFile()
        ? resolvedPath
        : path.join(buildDirectory, 'index.html');
      if (!fs.existsSync(filePath)) {
        response.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
        response.end('Build the storefront with npm run build before starting the production server.');
        return;
      }

      const contentType = filePath.endsWith('.html') ? 'text/html; charset=utf-8'
        : filePath.endsWith('.css') ? 'text/css; charset=utf-8'
          : filePath.endsWith('.js') ? 'text/javascript; charset=utf-8'
            : filePath.endsWith('.png') ? 'image/png'
              : 'application/octet-stream';
      response.writeHead(200, { 'Content-Type': contentType, 'X-Content-Type-Options': 'nosniff' });
      if (request.method === 'HEAD') {
        response.end();
        return;
      }
      fs.createReadStream(filePath).pipe(response);
    } catch (error) {
      if (response.headersSent) {
        response.destroy(error);
        return;
      }
      if (error.status) {
        respondJson(response, error.status, { message: error.message });
        return;
      }
      console.error('Request failed:', error.message);
      respondJson(response, 500, { message: 'The request could not be completed. Please try again.' });
    }
  });
  return server;
}

async function startServer() {
  if (!mongoUri) throw new Error('MONGODB_URI must be configured in .env before starting the API.');
  const mongoClient = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 10000 });
  try {
    await mongoClient.connect();
    const store = createMongoStore(mongoClient.db(databaseName));
    await store.initialize();
    const server = createServer(store);
    server.listen(PORT, () => {
      console.log(`House of Garg server listening on http://localhost:${PORT}`);
    });
    return { server, mongoClient };
  } catch (error) {
    await mongoClient.close();
    throw new Error(`Could not connect to MongoDB Atlas: ${error.message}`);
  }
}

if (require.main === module) {
  startServer().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { createServer, startServer };

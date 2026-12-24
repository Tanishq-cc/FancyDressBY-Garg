'use strict';

const { MongoClient } = require('mongodb');
const { createMongoAdminSessions } = require('./admin-sessions');
const { createMongoCustomerSessions } = require('./customer-auth');
const { createMongoStore } = require('./mongo-store');
const { createSmtpEmailSender } = require('./email-service');
const { createMongoOtpService } = require('./otp-service');
const { createServer } = require('./index');

const APP_CACHE_KEY = Symbol.for('house-of-garg.vercel-api');
const DATABASE_NAME = process.env.MONGODB_DB || 'house_of_garg';

async function initializeApi() {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not configured.');
  if (!process.env.OTP_SECRET) throw new Error('OTP_SECRET is not configured.');

  const mongoClient = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000 });
  try {
    await mongoClient.connect();
    const database = mongoClient.db(DATABASE_NAME);
    const store = createMongoStore(database);
    const otp = createMongoOtpService({
      sendEmail: createSmtpEmailSender(),
      collection: database.collection('otp_challenges'),
      secret: process.env.OTP_SECRET,
    });
    const adminSessions = createMongoAdminSessions({
      email: process.env.ADMIN_EMAIL,
      password: process.env.ADMIN_PASSWORD,
      collection: database.collection('admin_sessions'),
      secure: true,
    });
    const customerSessions = createMongoCustomerSessions({
      collection: database.collection('customer_sessions'),
      secure: true,
    });
    await Promise.all([
      store.initialize(),
      otp.initialize(),
      adminSessions.initialize(),
      customerSessions.initialize(),
    ]);

    return {
      mongoClient,
      server: createServer(store, { otp, adminSessions, customerSessions }),
    };
  } catch (error) {
    await mongoClient.close();
    throw error;
  }
}

async function getApiServer() {
  const cache = globalThis[APP_CACHE_KEY] || (globalThis[APP_CACHE_KEY] = {});
  if (!cache.serverPromise) {
    cache.serverPromise = initializeApi().catch((error) => {
      cache.serverPromise = null;
      throw error;
    });
  }
  return cache.serverPromise;
}

function dispatchRequest(server, request, response) {
  const requestUrl = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
  const apiPath = requestUrl.searchParams.get('__api_path');
  if (apiPath) {
    requestUrl.searchParams.delete('__api_path');
    request.url = `${apiPath}${requestUrl.search}`;
  }

  return new Promise((resolve, reject) => {
    response.once('finish', resolve);
    response.once('close', resolve);
    response.once('error', reject);
    server.emit('request', request, response);
  });
}

function createVercelHandler(loadServer = getApiServer) {
  return async function vercelHandler(request, response) {
    try {
      const { server } = await loadServer();
      await dispatchRequest(server, request, response);
    } catch (error) {
      console.error('Could not initialize the Vercel API:', error.message);
      if (response.headersSent) {
        response.destroy(error);
        return;
      }
      response.writeHead(503, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      response.end(JSON.stringify({
        message: 'The API could not initialize. Check its Vercel environment variables and MongoDB Atlas access.',
      }));
    }
  };
}

const handler = createVercelHandler();
handler.createVercelHandler = createVercelHandler;

module.exports = handler;

'use strict';

const path = require('node:path');
const dotenv = require('dotenv');

const envResult = dotenv.config({ path: path.join(__dirname, '.env') });
if (envResult.error && envResult.error.code !== 'ENOENT') {
  console.error(`Could not load .env: ${envResult.error.message}`);
  process.exitCode = 1;
} else {
  const { startServer } = require('./server/index');
  startServer().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

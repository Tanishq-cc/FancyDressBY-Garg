# House of Garg

## Run locally

1. Copy `.env.example` to `.env` (Node.js 20 or newer).
2. Set `MONGODB_URI` and `MONGODB_DB` for your Atlas cluster. Create a database user, allow your development IP in Network Access, and URL-encode special characters in the connection-string credentials.
3. Set `ADMIN_EMAIL` and a unique `ADMIN_PASSWORD` with at least 12 characters. Admin login is checked by the API and uses an HttpOnly session cookie.
4. Configure `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, and `SMTP_FROM`. Use the sender address authorized by your email provider. Port 465 usually uses `SMTP_SECURE=true`; port 587 usually uses `false`. For Gmail, use an app password rather than your regular account password. Restart the API after changing `.env`.
5. From the project folder, run `node index.js` (or `npm run start:api`) in one terminal to start the backend on port `3001`.
6. In another terminal run `npm start` (website on port `3000`) and open <http://localhost:3000>. Keep the API on `3001` in development; the frontend proxies API requests there.

On the first successful admin sign-in, existing browser costumes, bookings, and customer records are copied into an empty Atlas store. Once initialized, admin costume changes and booking changes are saved in MongoDB. Public collection pages refresh the shared catalog on focus and every 30 seconds.

The API sends single-use six-digit email verification codes. Codes expire after 10 minutes, can be attempted five times, and cannot be resent to the same address for 60 seconds. The API keeps pending codes in server memory and never returns them to the browser.

For a single-process production preview, run `npm run build` and then `npm run start:api`. The Node server serves the build and the verification API on the configured `PORT`.

The development proxy does not deploy the API to Vercel. For a Vercel-hosted frontend, deploy this Node API to a persistent Node host and configure `/api` requests to reach it through a same-origin rewrite. The current API keeps sessions in memory and is not suitable for stateless serverless functions without persistent session storage.

On a Node hosting provider, configure the required environment variables in its dashboard; a checked-in `.env` file is not needed. Keep secrets such as the Atlas URI, admin password, and SMTP password out of source control.

## Important demo limitations

MongoDB stores shared costumes, bookings, customer records, and scrypt-hashed customer passwords. Customer accounts require email OTP verification at signup; login only succeeds for registered accounts. Admin and customer sessions use HttpOnly cookies and are kept in API memory, so restarting the API signs users out. Password reset is not implemented yet.

Administrators can delete customer accounts from the customer register. Deletion also removes bookings associated with that customer’s current/previous email addresses or phone number and invalidates their active customer sessions.

## Tests

- `CI=true npm test -- --watchAll=false`
- `npm run test:api`
- `npm run build`

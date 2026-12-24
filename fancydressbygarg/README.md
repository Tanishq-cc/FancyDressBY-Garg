# House of Garg

## Run locally

1. Copy `.env.example` to `.env` (Node.js 20 or newer).
2. Set `MONGODB_URI` and `MONGODB_DB` for your Atlas cluster. Create a database user, allow your development IP in Network Access, and URL-encode special characters in the connection-string credentials.
3. Set `ADMIN_EMAIL` and a unique `ADMIN_PASSWORD` with at least 12 characters. Admin login is checked by the API and uses an HttpOnly session cookie.
4. Configure `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, and `SMTP_FROM`. Use the sender address authorized by your email provider. Port 465 usually uses `SMTP_SECURE=true`; port 587 usually uses `false`. For Gmail, use an app password rather than your regular account password. Restart the API after changing `.env`.
5. From the project folder, run `node index.js` (or `npm run start:api`) in one terminal to start the backend on port `3001`.
6. In another terminal run `npm start` (website on port `3000`) and open <http://localhost:3000>. Keep the API on `3001` in development; the frontend proxies API requests there.

On the first successful admin sign-in, existing browser costumes, bookings, and customer records are copied into an empty Atlas store. Once initialized, admin costume changes and booking changes are saved in MongoDB. Public collection pages refresh the shared catalog on focus and every 30 seconds.

The API sends single-use six-digit email verification codes. Codes expire after 10 minutes, can be attempted five times, and cannot be resent to the same address for 60 seconds. The local API keeps pending codes in server memory; Vercel stores them in MongoDB. Codes are never returned to the browser.

For a single-process production preview, run `npm run build` and then `npm run start:api`. The Node server serves the build and the verification API on the configured `PORT`.

For a combined Vercel deployment, set the Vercel project root directory to `fancydressbygarg`. `vercel.json` builds the storefront and rewrites `/api/*` requests through the shared Vercel Function in `api/handler.mjs`. Set `MONGODB_URI`, `MONGODB_DB`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `OTP_SECRET`, and all SMTP variables from `.env.example` in Vercel Project Settings → Environment Variables. `OTP_SECRET` must be at least 32 characters. Customer/admin sessions and OTP challenges are stored in MongoDB so they persist between serverless invocations. A local `.env` file is not deployed; never commit secrets.

## Important demo limitations

MongoDB stores shared costumes, bookings, customer records, and scrypt-hashed customer passwords. Customer accounts require email OTP verification at signup; login only succeeds for registered accounts. Sessions use HttpOnly cookies. The local Node server keeps sessions and OTP challenges in memory, while the Vercel handler persists them in MongoDB. Password reset is not implemented yet.

Administrators can delete customer accounts from the customer register. Deletion also removes bookings associated with that customer’s current/previous email addresses or phone number and invalidates their active customer sessions.

## Rentals, family sizes, and group bookings

- Online rental requests start as **Pending** and reserve the requested costume quantity until an administrator approves, rejects, or cancels them. In-store rentals remain immediately confirmed. Booking creation, date changes, and group conversion use MongoDB transactions to serialize inventory changes; use an Atlas replica set or another MongoDB deployment that supports transactions.
- Customers can save multiple private size profiles from **My Account**. Only the signed-in customer can list, edit, or delete their profiles. A booking stores a fitting snapshot only when a customer selects a profile; it is available to administrators with that booking and is excluded from the public catalog and browser booking cache.
- **School & group bookings** accepts multi-costume enquiries. Customers can check status using the enquiry ID and the contact email. Administrators can review stock, prepare, print, and email quotations through the configured SMTP server, record manual advances and balances, and convert confirmed enquiries into bookings. No payment gateway or paid API is used.
- Admins manage daily, weekly, and monthly rental schedules in **Rental calendar**, including pending approvals, date changes/extensions, returns, overdue rentals, and damaged stock. Rental stock remains aggregated by costume rather than tracked by individually serialized garments or size.

## Tests

- `CI=true npm test -- --watchAll=false`
- `npm run test:api`
- `npm run build`

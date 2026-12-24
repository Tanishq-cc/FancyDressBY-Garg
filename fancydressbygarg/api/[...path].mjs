import handler from '../server/vercel-handler.js';

export default handler;
export const config = { api: { bodyParser: false } };

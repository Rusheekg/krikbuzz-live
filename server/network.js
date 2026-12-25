import { isIP } from 'node:net';

export function origins() {
  const list = (process.env.CORS_ORIGIN || '').split(',').map(s => s.trim()).filter(Boolean);
  const production = process.env.NODE_ENV === 'production';
  if (production && !list.length) throw new Error('CORS_ORIGIN is required in production');
  for (const value of list) {
    if (value.includes('*') || !URL.canParse(value) || new URL(value).origin !== value ||
        !(production ? /^https:\/\// : /^https?:\/\//).test(value)) {
      throw new Error('CORS_ORIGIN must contain exact origins (HTTPS in production)');
    }
  }
  return list;
}

// Railway sends X-Real-IP. Render's public edge sets CF-Connecting-IP and overwrites any value
// the caller sent. Only these names can be chosen, and only the one header is ever read.
const ipHeaders = ['x-real-ip', 'cf-connecting-ip'];

export function configureProxy(app) {
  const hops = process.env.TRUST_PROXY_HOPS ?? '0';
  if (!['0', '1'].includes(hops)) throw new Error('TRUST_PROXY_HOPS must be 0 or 1');
  const header = (process.env.CLIENT_IP_HEADER || 'x-real-ip').toLowerCase();
  if (!ipHeaders.includes(header)) throw new Error('CLIENT_IP_HEADER must be x-real-ip or cf-connecting-ip');
  app.set('trust proxy', Number(hops));
  app.use((req, _res, next) => {
    // Never extend a caller-provided forwarding chain.
    delete req.headers['x-forwarded-for'];
    const ip = req.headers[header];
    if (hops === '1' && isIP(ip)) req.headers['x-forwarded-for'] = ip;
    next();
  });
}

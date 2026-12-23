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

export function configureProxy(app) {
  const hops = process.env.TRUST_PROXY_HOPS ?? '0';
  if (!['0', '1'].includes(hops)) throw new Error('TRUST_PROXY_HOPS must be 0 or 1');
  app.set('trust proxy', Number(hops));
  app.use((req, _res, next) => {
    // Railway documents X-Real-IP. Never extend a caller-provided forwarding chain.
    delete req.headers['x-forwarded-for'];
    const ip = req.headers['x-real-ip'];
    if (hops === '1' && isIP(ip)) req.headers['x-forwarded-for'] = ip;
    next();
  });
}

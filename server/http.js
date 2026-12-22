import { rateLimit } from 'express-rate-limit';
import { pool } from './db.js';

export function handle(handler) {
  return (req, res, next) => handler(req, res, next).catch(next);
}

export function limit(options = {}) {
  return rateLimit({
    windowMs: 60_000, limit: 10, message: { error: 'Rate limit exceeded' }, ...options,
  });
}

export const knownMatch = handle(async (req, res, next) => {
  const match = await pool.query('SELECT 1 FROM matches WHERE id=$1', [req.params.id]);
  if (!match.rowCount) return res.status(404).json({ error: 'Unknown match' });
  next();
});

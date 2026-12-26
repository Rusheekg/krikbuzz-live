import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { pool } from './db.js';
import { handle, limit } from './http.js';
import { signup, login, validate } from './schemas.js';

export function checkSecret() {
  const secret = process.env.JWT_SECRET?.trim();
  if (!secret || secret === 'change-me') throw new Error('Set a private JWT_SECRET before starting');
  return secret;
}

function session({ id, name, email, role }) {
  const token = jwt.sign({ role }, checkSecret(), {
    subject: id, expiresIn: process.env.JWT_EXPIRES_IN || '12h',
  });
  return { token, user: { id, name, email, role } };
}

export function requireAuth(req, res, next) {
  const token = /^Bearer (\S+)$/i.exec(req.get('authorization') || '')?.[1];
  try {
    const { sub, role } = jwt.verify(token, checkSecret(), { algorithms: ['HS256'] });
    if (!sub || !['admin', 'fan'].includes(role)) throw new Error();
    req.user = { id: sub, role };
  } catch {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  next();
}

export function requireRole(role) {
  return (req, res, next) => {
    if (req.user.role !== role) return res.status(403).json({ error: 'Forbidden' });
    next();
  };
}

export function authRoutes(app) {
  app.post('/api/auth/signup', limit({ limit: 20 }), validate(signup), handle(async (req, res) => {
    const { name, email, password } = req.body;
    const { rows: [user] } = await pool.query(`
      INSERT INTO users (id, email, name, password_hash, role, created_at)
      VALUES ($1,$2,$3,$4,'fan',now()) ON CONFLICT (email) DO NOTHING
      RETURNING id, email, name, role`, [randomUUID(), email, name, await bcrypt.hash(password, 10)]);
    if (!user) return res.status(409).json({ error: 'Email taken' });
    res.status(201).json(session(user));
  }));

  app.post('/api/auth/login', limit(), validate(login), handle(async (req, res) => {
    const { email, password } = req.body;
    const { rows: [user] } = await pool.query('SELECT * FROM users WHERE email=$1', [email]);
    if (!user || !await bcrypt.compare(password, user.password_hash)) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }
    res.json(session(user));
  }));
}

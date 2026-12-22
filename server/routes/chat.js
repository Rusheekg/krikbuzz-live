import { pool } from '../db.js';
import { requireAuth } from '../auth.js';
import { handle, knownMatch, limit } from '../http.js';
import { chat, validate } from '../schemas.js';

export function chatRoutes(router, isAbusive = () => false) {
  const throttle = limit({
    windowMs: 10_000, limit: 5,
    keyGenerator: req => `${req.user.id}:${req.params.id}`,
  });
  router.post('/:id/chat', requireAuth, validate(chat), knownMatch, throttle, handle(async (req, res) => {
    const { text } = req.body;
    if (await isAbusive(text)) return res.status(422).json({ error: 'Abusive message' });
    const { rows: [message] } = await pool.query(`
      INSERT INTO chat_messages (match_id,user_id,text,created_at)
      VALUES ($1,$2,$3,now()) RETURNING *`, [req.params.id, req.user.id, text]);
    res.status(201).json({ message });
  }));
}

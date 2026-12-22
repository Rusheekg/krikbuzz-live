import { pool } from '../db.js';
import { requireAuth } from '../auth.js';
import { handle, knownMatch, limit } from '../http.js';
import { broadcast, messages } from '../hub.js';
import { isAbusive } from '../moderation.js';
import { chat, validate } from '../schemas.js';

export function chatRoutes(router, moderate = isAbusive) {
  const throttle = limit({
    windowMs: 10_000, limit: 5,
    keyGenerator: req => `${req.user.id}:${req.params.id}`,
  });
  router.get('/:id/chat', validate(), knownMatch, handle(async (req, res) => {
    const { rows } = await pool.query(`
      SELECT * FROM (
        SELECT c.id, u.name AS user, c.text, c.created_at
        FROM chat_messages c JOIN users u ON u.id=c.user_id
        WHERE c.match_id=$1 ORDER BY c.id DESC LIMIT 50) recent
      ORDER BY id`, [req.params.id]);
    res.json({ messages: rows.map(m => ({ ...m, id: Number(m.id) })) });
  }));

  router.post('/:id/chat', requireAuth, validate(chat), knownMatch, throttle, handle(async (req, res) => {
    const { text } = req.body;
    if (await moderate(text)) return res.status(422).json({ error: 'Abusive message' });
    const { rows: [row] } = await pool.query(`
      INSERT INTO chat_messages (match_id,user_id,text,created_at)
      VALUES ($1,$2,$3,now()) RETURNING *,
        (SELECT name FROM users WHERE id=chat_messages.user_id) AS name`, [req.params.id, req.user.id, text]);
    const { name, ...message } = row;
    broadcast(message.match_id, messages.chat(message.id, name, message.text, message.created_at));
    res.status(201).json({ message });
  }));
}

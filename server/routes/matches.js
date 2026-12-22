import { pool } from '../db.js';
import { requireAuth, requireRole } from '../auth.js';
import { handle, knownMatch } from '../http.js';
import { balls, validate } from '../schemas.js';
import { tick } from '../sim.js';

export function matchRoutes(router) {
  router.get('/', validate(), handle(async (_req, res) => {
    const { rows } = await pool.query('SELECT * FROM matches ORDER BY id');
    res.json({ matches: rows.map(m => ({ ...m, next_seq: Number(m.next_seq) })) });
  }));

  router.get('/:id/balls', validate(undefined, balls), knownMatch, handle(async (req, res) => {
    const { since, limit } = req.query;
    const { rows } = await pool.query(`
      SELECT * FROM balls WHERE match_id=$1 AND seq>$2 ORDER BY seq LIMIT $3`,
    [req.params.id, since, limit]);
    const page = rows.map(ball => ({ ...ball, seq: Number(ball.seq) }));
    res.json({ balls: page, next_since: page.at(-1)?.seq ?? since });
  }));

  router.post('/:id/simulate', requireAuth, requireRole('admin'), validate(), handle(async (req, res) => {
    const result = await tick(req.params.id, { manual: true });
    if (!result) return res.status(409).json({ error: 'intermission' });
    res.json({ status: 'generated', ball: result.ball });
  }));
}

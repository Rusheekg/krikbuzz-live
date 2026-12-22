import { pool } from '../db.js';
import { requireAuth, requireRole } from '../auth.js';
import { handle, knownMatch } from '../http.js';
import { balls, validate } from '../schemas.js';
import { tick } from '../sim.js';

export function matchRoutes(router) {
  router.get('/', validate(), handle(async (_req, res) => {
    const { rows } = await pool.query(`
      SELECT m.*, bat.name AS batting_team, bowl.name AS bowling_team
      FROM matches m
      JOIN teams bat ON bat.id=m.batting_team_id
      JOIN teams bowl ON bowl.id=m.bowling_team_id
      ORDER BY m.id`);
    // latest_seq is the newest delivered ball; 0 when nothing has been bowled.
    res.json({
      matches: rows.map(m => ({ ...m, next_seq: Number(m.next_seq), latest_seq: Number(m.next_seq) - 1 })),
    });
  }));

  router.get('/:id/balls', validate(undefined, balls), knownMatch, handle(async (req, res) => {
    const { since, limit } = req.query;
    const { rows } = await pool.query(`
      SELECT b.*, batter.name AS batter, bowler.name AS bowler
      FROM balls b
      JOIN players batter ON batter.id=b.batter_id
      JOIN players bowler ON bowler.id=b.bowler_id
      WHERE b.match_id=$1 AND b.seq>$2 ORDER BY b.seq LIMIT $3`,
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

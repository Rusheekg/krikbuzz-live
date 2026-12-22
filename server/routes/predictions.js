import { pool, transaction } from '../db.js';
import { requireAuth } from '../auth.js';
import { handle, knownMatch } from '../http.js';
import { prediction, validate } from '../schemas.js';

async function predict(id, userId, { innings, over, bucket }) {
  return transaction(async client => {
    const { rows: [match] } = await client.query(
      'SELECT * FROM matches WHERE id=$1 FOR UPDATE', [id]);
    if (!match) return { status: 404, body: { error: 'Unknown match' } };

    // A wide or no-ball starts the over even when ball_in_over is still zero.
    const started = await client.query(`
      SELECT 1 FROM balls WHERE match_id=$1 AND cycle=$2 AND innings=$3 AND over_no=$4 LIMIT 1`,
    [id, match.cycle, match.innings, match.over_no]);
    const target = match.over_no + started.rowCount;
    if (match.status !== 'live' || innings !== match.innings || over !== target) {
      return { status: 409, body: { error: 'Prediction locked' } };
    }
    const { rows: [entry] } = await client.query(`
      INSERT INTO predictions (match_id, cycle, user_id, innings, over_no, bucket, status, created_at)
      VALUES ($1,$2,$3,$4,$5,$6,'open',now())
      ON CONFLICT (match_id, cycle, user_id, innings, over_no) DO NOTHING RETURNING *`,
    [id, match.cycle, userId, innings, over, bucket]);
    if (!entry) return { status: 409, body: { error: 'Duplicate prediction' } };
    return { status: 201, body: { prediction: entry } };
  });
}

export function predictionRoutes(router) {
  router.post('/:id/predictions', requireAuth, validate(prediction), handle(async (req, res) => {
    const { status, body } = await predict(req.params.id, req.user.id, req.body);
    res.status(status).json(body);
  }));

  router.get('/:id/leaderboard', validate(), knownMatch, handle(async (req, res) => {
    const { rows } = await pool.query(`
      SELECT u.name, coalesce(sum(p.points),0)::int AS points
      FROM predictions p JOIN users u ON u.id=p.user_id
      JOIN matches m ON m.id=p.match_id AND m.cycle=p.cycle
      WHERE m.id=$1 GROUP BY u.id ORDER BY points DESC, u.name`, [req.params.id]);
    res.json({ leaderboard: rows });
  }));
}

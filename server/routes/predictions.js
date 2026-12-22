import { pool, transaction } from '../db.js';
import { requireAuth } from '../auth.js';
import { handle, knownMatch } from '../http.js';
import { leaderboard } from '../predictions.js';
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
      return { status: 409, body: { error: 'Prediction locked', code: 'locked' } };
    }
    const { rows: [entry] } = await client.query(`
      INSERT INTO predictions (match_id, cycle, user_id, innings, over_no, bucket, status, created_at)
      VALUES ($1,$2,$3,$4,$5,$6,'open',now())
      ON CONFLICT (match_id, cycle, user_id, innings, over_no) DO NOTHING RETURNING *`,
    [id, match.cycle, userId, innings, over, bucket]);
    if (!entry) return { status: 409, body: { error: 'Duplicate prediction', code: 'duplicate' } };
    return { status: 201, body: { prediction: entry } };
  });
}

// The first over of the current innings with no stored delivery (same rule as predict).
async function targetOver(id) {
  const { rows: [match] } = await pool.query('SELECT * FROM matches WHERE id=$1', [id]);
  if (match.status !== 'live') return null;
  const started = await pool.query(`
    SELECT 1 FROM balls WHERE match_id=$1 AND cycle=$2 AND innings=$3 AND over_no=$4 LIMIT 1`,
  [id, match.cycle, match.innings, match.over_no]);
  const over = match.over_no + started.rowCount;
  return over > 20 ? null : { cycle: match.cycle, innings: match.innings, over };
}

export function predictionRoutes(router) {
  router.get('/:id/prediction-target', validate(), knownMatch, handle(async (req, res) => {
    res.json({ target: await targetOver(req.params.id) });
  }));

  router.get('/:id/predictions', requireAuth, validate(), knownMatch, handle(async (req, res) => {
    const { rows } = await pool.query(`
      SELECT p.id, p.cycle, p.innings, p.over_no, p.bucket, p.status, p.actual_runs, p.points,
        p.scored_at, p.created_at
      FROM predictions p JOIN matches m ON m.id=p.match_id AND m.cycle=p.cycle
      WHERE p.match_id=$1 AND p.user_id=$2 ORDER BY p.innings, p.over_no`, [req.params.id, req.user.id]);
    res.json({ predictions: rows });
  }));

  router.post('/:id/predictions', requireAuth, validate(prediction), handle(async (req, res) => {
    const { status, body } = await predict(req.params.id, req.user.id, req.body);
    res.status(status).json(body);
  }));

  router.get('/:id/leaderboard', validate(), knownMatch, handle(async (req, res) => {
    res.json({ leaderboard: await leaderboard(pool, req.params.id) });
  }));
}

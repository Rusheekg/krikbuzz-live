import { pool } from '../db.js';
import { requireAuth, requireRole } from '../auth.js';
import { handle, knownMatch } from '../http.js';
import { balls, validate } from '../schemas.js';
import { tick } from '../sim.js';
import { oversString } from '../score.js';

// Read-only snapshot for the match hero: current batters, bowler and every innings
// score of the current cycle. One statement, so every part comes from one snapshot.
export async function matchState(matchId) {
  const { rows: [m] } = await pool.query(`
    WITH m AS (
      SELECT m.*, s.name AS striker, n.name AS non_striker, bw.name AS bowler
      FROM matches m
      JOIN players s ON s.id=m.striker_id
      JOIN players n ON n.id=m.non_striker_id
      JOIN players bw ON bw.id=m.bowler_id
      WHERE m.id=$1
    ), cur AS (
      SELECT b.* FROM balls b JOIN m ON b.match_id=m.id AND b.cycle=m.cycle
    )
    SELECT m.status, m.cycle, m.innings, m.next_seq - 1 AS latest_seq, m.batting_team_id,
      m.runs, m.wickets, m.legal_balls, m.striker_id, m.non_striker_id,
      m.striker, m.non_striker, m.bowler,
      (SELECT coalesce(json_agg(x), '[]') FROM (
        SELECT batter_id AS id, sum(batter_runs)::int AS runs,
          count(*) FILTER (WHERE extra_type IS DISTINCT FROM 'wide')::int AS balls
        FROM cur WHERE innings=m.innings AND batter_id IN (m.striker_id, m.non_striker_id)
        GROUP BY batter_id) x) AS batting,
      (SELECT json_build_object('legal', count(*) FILTER (WHERE legal),
          'runs', coalesce(sum(batter_runs + extra_runs), 0), 'wickets', count(*) FILTER (WHERE is_wicket))
        FROM cur WHERE innings=m.innings AND bowler_id=m.bowler_id) AS bowling,
      (SELECT coalesce(json_agg(i ORDER BY i.innings), '[]') FROM (
        SELECT DISTINCT ON (innings) innings, batting_team_id AS team_id,
          score_after AS runs, wickets_after AS wickets, overs_after AS overs
        FROM cur ORDER BY innings, seq DESC) i) AS innings_rows
    FROM m`, [matchId]);

  const live = m.status === 'live';
  const figures = id => m.batting.find(b => b.id === id) ?? { runs: 0, balls: 0 };
  const batter = (id, name, on_strike) => ({ name, runs: figures(id).runs, balls: figures(id).balls, on_strike });
  // While live the match row is the current innings, even before its first ball.
  const innings_scores = m.innings_rows.filter(row => !live || row.innings !== m.innings);
  if (live) {
    innings_scores.push({
      innings: m.innings, team_id: m.batting_team_id, runs: m.runs, wickets: m.wickets,
      overs: oversString(m.legal_balls),
    });
  }
  return {
    status: m.status, cycle: m.cycle, innings: m.innings, latest_seq: Number(m.latest_seq),
    batters: live
      ? [batter(m.striker_id, m.striker, true), batter(m.non_striker_id, m.non_striker, false)]
      : [],
    bowler: live
      ? { name: m.bowler, overs: oversString(m.bowling.legal), runs: m.bowling.runs, wickets: m.bowling.wickets }
      : null,
    innings_scores,
  };
}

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

  router.get('/:id/state', validate(), knownMatch, handle(async (req, res) => {
    res.json({ state: await matchState(req.params.id) });
  }));

  router.post('/:id/simulate', requireAuth, requireRole('admin'), validate(), handle(async (req, res) => {
    const result = await tick(req.params.id, { manual: true });
    if (!result) return res.status(409).json({ error: 'intermission' });
    res.json({ status: 'generated', ball: result.ball });
  }));
}

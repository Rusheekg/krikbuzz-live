import { generate } from './ai.js';
import { withinDeadline } from './ask.js';
import { pool } from './db.js';
import { rephrase } from './grounding.js';
import { oversString } from './score.js';

const DEADLINE_MS = 1500;
const vocabulary = 'finished ended closed innings total scored posted made reached overs over after in on with for';

// Latest innings that is over: any earlier (cycle, innings), or the current one at intermission.
// Every fact comes from the stored balls of that one innings.
const query = `
  WITH m AS (SELECT cycle, innings, status FROM matches WHERE id=$1),
  done AS (
    SELECT b.cycle, b.innings FROM balls b, m
    WHERE b.match_id=$1 AND (b.cycle*2 + b.innings < m.cycle*2 + m.innings
      OR (m.status='intermission' AND b.cycle=m.cycle AND b.innings=m.innings))
    GROUP BY b.cycle, b.innings ORDER BY b.cycle DESC, b.innings DESC LIMIT 1),
  inn AS (
    SELECT b.* FROM balls b JOIN done d ON d.cycle=b.cycle AND d.innings=b.innings WHERE b.match_id=$1)
  SELECT d.cycle, d.innings,
    (SELECT row_to_json(f) FROM (
      SELECT t.name AS team, last.score_after, last.wickets_after, last.overs_after,
        (SELECT sum(coalesce(batter_runs,0) + coalesce(extra_runs,0))::int FROM inn) AS runs,
        (SELECT count(*) FILTER (WHERE is_wicket)::int FROM inn) AS wickets,
        (SELECT count(*) FILTER (WHERE legal)::int FROM inn) AS legal
      FROM (SELECT * FROM inn ORDER BY seq DESC LIMIT 1) last
      LEFT JOIN teams t ON t.id=last.batting_team_id) f) AS final,
    (SELECT row_to_json(x) FROM (
      SELECT p.name, coalesce(sum(batter_runs),0)::int AS runs,
        count(*) FILTER (WHERE extra_type IS DISTINCT FROM 'wide')::int AS balls
      FROM inn JOIN players p ON p.id=inn.batter_id GROUP BY p.id, p.name
      ORDER BY 2 DESC, 3, p.name LIMIT 1) x) AS top_scorer,
    (SELECT row_to_json(x) FROM (
      SELECT p.name, count(*) FILTER (WHERE is_wicket)::int AS wickets,
        sum(coalesce(batter_runs,0) + coalesce(extra_runs,0))::int AS runs
      FROM inn JOIN players p ON p.id=inn.bowler_id GROUP BY p.id, p.name
      ORDER BY 2 DESC, 3, p.name LIMIT 1) x) AS best_bowler,
    (SELECT row_to_json(x) FROM (
      SELECT over_no AS over, sum(coalesce(batter_runs,0) + coalesce(extra_runs,0))::int AS runs
      FROM inn WHERE over_no IS NOT NULL GROUP BY over_no ORDER BY 2 DESC, 1 LIMIT 1) x) AS biggest_over
  FROM done d`;

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function facts({ final, top_scorer: top, best_bowler: bowler, biggest_over: over }) {
  if (!final?.team) return null;
  const runs = final.score_after ?? final.runs ?? 0;
  const wickets = final.wickets_after ?? final.wickets ?? 0;
  const overs = final.overs_after ?? oversString(final.legal ?? 0);
  const highlights = [];
  if (top?.runs > 0) highlights.push(`${top.name} top scored with ${plural(top.runs, 'run')} from ${plural(top.balls, 'ball')}.`);
  if (bowler?.wickets > 0) highlights.push(`${bowler.name} took ${plural(bowler.wickets, 'wicket')} for ${plural(bowler.runs, 'run')}.`);
  if (over?.runs > 0) highlights.push(`Over ${over.over} was the biggest, with ${plural(over.runs, 'run')}.`);
  return {
    team: final.team, runs, wickets, overs, highlights,
    text: `${final.team} finished on ${runs}/${wickets} after ${overs} overs.`,
  };
}

// The result is cached for the process, including a template after an AI miss, so one innings
// costs at most one AI call. shortcut: in-memory cache, resets on restart; upgrade if AI cost matters.
const cache = new Map();

async function reword(f, llm) {
  const line = await withinDeadline(rephrase('summary', f.text, [f.team], vocabulary, llm), DEADLINE_MS);
  return line ? { text: line.text, source: 'llm' } : { text: f.text, source: 'template' };
}

export async function inningsSummary(matchId, llm = generate) {
  const { rows: [row] } = await pool.query(query, [matchId]);
  const f = row && facts(row);
  if (!f) return null;
  const key = `${matchId}:${row.cycle}:${row.innings}`;
  if (!cache.has(key)) {
    cache.set(key, reword(f, llm).catch(() => ({ text: f.text, source: 'template' })));
    if (cache.size > 100) cache.delete(cache.keys().next().value);
  }
  const { text, source } = await cache.get(key);
  return {
    cycle: row.cycle, innings: row.innings, team: f.team,
    score: { runs: f.runs, wickets: f.wickets, overs: f.overs },
    summary: text, highlights: f.highlights, source,
  };
}

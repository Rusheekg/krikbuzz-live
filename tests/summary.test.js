import { randomUUID } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';
import request from 'supertest';
import './testSchema.js';
import { pool } from '../server/db.js';
import { createApp } from '../server/app.js';
import { createLLM } from '../server/ai.js';
import { inningsSummary } from '../server/summary.js';

const env = {
  LLM_PROVIDER: 'google', LLM_API_KEY: 'dummy', LLM_RPM: '20', LLM_SECONDARY_RPM: '10',
  LLM_SECONDARY_DAILY_BUDGET: '450', LLM_SECONDARY_RESERVED: '100', LLM_DAILY_BUDGET_REQUESTS: '1000',
  LLM_TIMEOUT_MS: '1000',
};
const reply = text => Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }] });
const line = 'Tigers finished on 13/1 after 1.4 overs.';

let id;
async function match(status = 'live', cycle = 1, innings = 2) {
  id = randomUUID();
  await pool.query(`
    INSERT INTO matches (id, status, cycle, batting_team_id, bowling_team_id, innings, over_no, ball_in_over,
      runs, wickets, legal_balls, striker_id, non_striker_id, bowler_id, next_seq, updated_at)
    VALUES ($1,$2,$3,'lions','tigers',$4,1,0,0,0,0,'lions-1','lions-2','tigers-8',1,now())`, [id, status, cycle, innings]);
}
// Innings 1 (tigers): Arin 6+4 off two balls, one wicket, over 1 = 11 runs, over 2 = 2 runs. Innings 2 is in progress.
const balls = [
  [1, 1, 1, 'tigers-1', 6, 0, null, false, true], [2, 1, 1, 'tigers-1', 4, 0, null, false, true],
  [3, 1, 1, 'tigers-2', 0, 0, null, true, true], [4, 1, 1, 'tigers-3', 1, 0, null, false, true],
  [5, 1, 2, 'tigers-3', 1, 0, null, false, true], [6, 1, 2, 'tigers-3', 0, 1, 'wide', false, false],
];
async function insertBalls() {
  for (const [seq, innings, over, batter, runs, extra, type, wicket, legal] of balls) {
    await pool.query(`
      INSERT INTO balls (match_id, cycle, seq, innings, over_no, batter_id, bowler_id, batting_team_id,
        batter_runs, extra_runs, extra_type, is_wicket, legal, score_after, wickets_after, overs_after)
      VALUES ($1,1,$2,1,$3,$4,'lions-8','tigers',$5,$6,$7,$8,$9,$10,$11,$12)`,
    [id, seq, over, batter, runs, extra, type, wicket, legal, seq === 6 ? 13 : null, seq === 6 ? 1 : null, seq === 6 ? '1.4' : null]);
  }
  await pool.query(`INSERT INTO balls (match_id, cycle, seq, innings, over_no, batter_id, bowler_id,
    batting_team_id, batter_runs, extra_runs, is_wicket, legal) VALUES ($1,1,7,2,1,'lions-1','tigers-8','lions',6,0,false,true)`, [id]);
}
const get = path => request(createApp()).get(`/api/matches/${id}${path}`);

beforeEach(() => match());

it('validates input and returns null before any innings has ended', async () => {
  await request(createApp()).get('/api/matches/nope/summary').expect(404);
  await get('/summary?x=1').expect(400);
  await get('/summary').expect(200, { summary: null });
  await insertBalls();
  await pool.query("UPDATE matches SET innings=1 WHERE id=$1", [id]); // innings 1 is still being played
  await get('/summary').expect(200, { summary: null });
});

it('computes score, top scorer, best bowler and biggest over in SQL, with a template when AI is off', async () => {
  await insertBalls();
  const { body } = await get('/summary').expect(200);
  const { rows: [{ name: bowler }] } = await pool.query("SELECT name FROM players WHERE id='lions-8'");
  const { rows: [{ name: batter }] } = await pool.query("SELECT name FROM players WHERE id='tigers-1'");
  expect(body.summary).toEqual({
    cycle: 1, innings: 1, team: 'Tigers', score: { runs: 13, wickets: 1, overs: '1.4' },
    summary: line, source: 'template',
    highlights: [`${batter} top scored with 10 runs from 2 balls.`, `${bowler} took 1 wicket for 13 runs.`,
      'Over 1 was the biggest, with 11 runs.'],
  });
});

it('reports a finished match innings at intermission and survives missing numbers', async () => {
  await pool.query("UPDATE matches SET status='intermission', innings=1 WHERE id=$1", [id]);
  await pool.query(`INSERT INTO balls (match_id, cycle, seq, innings, batter_id, bowler_id, batting_team_id)
    VALUES ($1,1,1,1,'tigers-1','lions-8','tigers')`, [id]);
  const { body } = await get('/summary').expect(200);
  expect(body.summary).toMatchObject({ innings: 1, team: 'Tigers', score: { runs: 0, wickets: 0, overs: '0.0' },
    highlights: [], source: 'template' });
});

it('rewords once with the AI, then serves the cache without another call', async () => {
  await insertBalls();
  const request = vi.fn(() => reply('Tigers finished on 13/1 after 1.4 overs!'));
  const llm = createLLM(env, request);
  const first = await inningsSummary(id, llm);
  expect(first).toMatchObject({ source: 'llm', summary: 'Tigers finished on 13/1 after 1.4 overs!' });
  expect(await inningsSummary(id, llm)).toEqual(first);
  expect(request).toHaveBeenCalledTimes(1);
});

it.each([
  ['an ungrounded number', () => reply('Tigers finished on 14/1 after 1.4 overs.')],
  ['a provider error', () => new Response(null, { status: 503 })],
])('uses the template after %s and still makes only one call', async (_, answer) => {
  await insertBalls();
  const request = vi.fn(answer);
  const llm = createLLM(env, request);
  const [a, b] = await Promise.all([inningsSummary(id, llm), inningsSummary(id, llm)]);
  expect(a).toMatchObject({ source: 'template', summary: line });
  expect(b).toEqual(a);
  await inningsSummary(id, llm);
  expect(request).toHaveBeenCalledTimes(1);
});

it('falls back to the template when the AI misses the deadline', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    await insertBalls();
    const llm = createLLM(env, () => new Promise(() => {}));
    const result = inningsSummary(id, llm);
    await vi.waitFor(() => vi.advanceTimersByTime(1600) && expect(vi.getTimerCount()).toBe(0));
    expect(await result).toMatchObject({ source: 'template' });
  } finally {
    vi.useRealTimers();
  }
});

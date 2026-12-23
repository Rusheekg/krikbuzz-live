import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { beforeEach, expect, it, vi } from 'vitest';
import { pool } from '../server/db.js';
import { nextDelivery, startSimulator, tick } from '../server/sim.js';
import { schema } from './testSchema.js';

let id;

beforeEach(async () => {
  id = randomUUID();
  await pool.query(`
    INSERT INTO matches (
      id, status, cycle, batting_team_id, bowling_team_id, innings,
      over_no, ball_in_over, runs, wickets, legal_balls, target,
      striker_id, non_striker_id, bowler_id, next_seq, updated_at
    ) SELECT $1, status, cycle, batting_team_id, bowling_team_id, innings,
      over_no, ball_in_over, runs, wickets, legal_balls, target,
      striker_id, non_striker_id, bowler_id, next_seq, updated_at
    FROM matches WHERE id='demo'`, [id]);
});

async function state() {
  return (await pool.query('SELECT * FROM matches WHERE id=$1', [id])).rows[0];
}

async function sequences() {
  const { rows } = await pool.query('SELECT seq FROM balls WHERE match_id=$1 ORDER BY seq', [id]);
  return rows.map(row => Number(row.seq));
}

// Find a deterministic cursor for each scenario without relying on a particular seed.
async function selectDelivery(predicate) {
  const match = await state();
  for (let seq = Number(match.next_seq); seq <= 1000; seq++) {
    if (predicate(nextDelivery({ ...match, next_seq: seq }))) {
      await pool.query('UPDATE matches SET next_seq=$2 WHERE id=$1', [id, seq]);
      return seq;
    }
  }
  throw new Error('No matching delivery');
}

it('weights extras, wickets and runs and reproduces a cycle from its cursor', () => {
  const samples = Array.from({ length: 1000 }, (_, i) => nextDelivery({}, () => (i + 0.5) / 1000));
  expect(samples.filter(d => d.is_wicket)).toHaveLength(50);
  expect(samples.filter(d => !d.legal)).toHaveLength(50);
  expect(samples.every(d => !d.is_wicket || (d.legal && d.batter_runs === 0))).toBe(true);
  expect(new Set(samples.map(d => d.batter_runs))).toEqual(new Set([0, 1, 2, 3, 4, 5, 6]));
  const draws = cycle => Array.from({ length: 20 }, (_, i) => nextDelivery({ cycle, next_seq: i + 1 }));
  expect(draws(1)).toEqual(draws(1));
  expect(draws(2)).not.toEqual(draws(1));
});

it('advances exactly once per tick and resumes in a new process with no gaps', async () => {
  const first = await tick(id);
  expect(first.ball.seq).toBe(1);
  expect((await state()).next_seq).toBe('2');
  expect((await tick(id)).ball.seq).toBe(2);
  const saved = await state();
  expect(saved.next_seq).toBe('3');

  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
    import { tick } from './server/sim.js';
    import { pool } from './server/db.js';
    console.log(JSON.stringify(await tick(process.argv[1])));
    await pool.end();
  `, id], { env: { ...process.env, PGOPTIONS: `-c search_path=${schema}` } });
  const { ball, scoreboard } = JSON.parse(stdout);
  expect(ball).toMatchObject({ ...nextDelivery(saved), seq: 3, batter_id: saved.striker_id });
  expect(scoreboard.runs).toBe(saved.runs + ball.batter_runs + ball.extra_runs);
  expect(await sequences()).toEqual([1, 2, 3]);
  expect((await state()).next_seq).toBe('4');
});

it('serializes parallel ticks and keeps scores in sequence order', async () => {
  const outcomes = await Promise.all(Array.from({ length: 12 }, () => tick(id)));
  const ordered = outcomes.map(o => o.ball).sort((a, b) => a.seq - b.seq);
  expect(ordered.map(b => b.seq)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
  expect(await sequences()).toEqual(ordered.map(b => b.seq));
  let runs = 0;
  for (const ball of ordered) {
    runs += ball.batter_runs + ball.extra_runs;
    expect(ball.score_after).toBe(runs);
  }
  expect(await state()).toMatchObject({ next_seq: '13', runs });
});

it('rolls back the ball if the match update fails', async () => {
  // PostgreSQL can insert this seq but cannot increment it in the UPDATE.
  await pool.query('UPDATE matches SET next_seq=9223372036854775807 WHERE id=$1', [id]);
  const initial = await state();
  await expect(tick(id)).rejects.toMatchObject({ code: '22003' });
  expect(await sequences()).toEqual([]);
  expect(await state()).toEqual(initial);
});

it.each(['wide', 'noball'])('counts a %s without advancing the over or changing strike', async type => {
  await selectDelivery(d => d.extra_type === type);
  const { ball, scoreboard } = await tick(id);
  expect(ball).toMatchObject({ legal: false, extra_runs: 1, batter_runs: 0 });
  expect(scoreboard).toMatchObject({ runs: 1, overs: '0.0' });
  expect(await state()).toMatchObject({ legal_balls: 0, ball_in_over: 0, striker_id: 'tigers-1' });
});

it('rotates on singles, replaces a dismissed batter and swaps ends at six legal balls', async () => {
  await selectDelivery(d => d.batter_runs === 1);
  await tick(id);
  expect(await state()).toMatchObject({ striker_id: 'tigers-2', non_striker_id: 'tigers-1' });
  await selectDelivery(d => d.is_wicket);
  await pool.query('UPDATE matches SET legal_balls=5, ball_in_over=5 WHERE id=$1', [id]);
  const { ball } = await tick(id);
  expect(ball).toMatchObject({ batter_id: 'tigers-2', ball_in_over: 6, over_no: 1, overs_after: '1.0' });
  expect(await state()).toMatchObject({
    striker_id: 'tigers-1', non_striker_id: 'tigers-3', wickets: 1,
    over_no: 2, ball_in_over: 0, bowler_id: 'lions-9',
  });
});

it('preserves the final ball, starts the chase, pauses and swaps opening teams next cycle', async () => {
  const seq = await selectDelivery(d => d.legal);
  await pool.query(`UPDATE matches SET runs=140, legal_balls=119, over_no=20,
    ball_in_over=5 WHERE id=$1`, [id]);
  const last = await tick(id);
  expect(last.ball).toMatchObject({ innings: 1, over_no: 20, ball_in_over: 6, batting_team_id: 'tigers' });
  expect(last.scoreboard).toMatchObject({ overs: '20.0', runs: last.ball.score_after, target: null });
  expect(await state()).toMatchObject({
    innings: 2, cycle: 1, over_no: 1, ball_in_over: 0, legal_balls: 0, runs: 0, wickets: 0,
    target: last.ball.score_after + 1, striker_id: 'lions-1', non_striker_id: 'lions-2',
    bowler_id: 'tigers-8', batting_team_id: 'lions', bowling_team_id: 'tigers',
  });

  await pool.query(`UPDATE matches SET legal_balls=119, over_no=20, ball_in_over=5 WHERE id=$1`, [id]);
  let final;
  do {
    final = await tick(id);
  } while (!final.ball.legal);
  expect(final.result.winner).toBe('tigers');
  const paused = await state();
  expect(paused.status).toBe('intermission');
  expect(await tick(id)).toBeNull();
  expect(await state()).toEqual(paused);
  await pool.query("UPDATE matches SET updated_at=now()-interval '20 seconds' WHERE id=$1", [id]);
  const restart = await tick(id);
  expect(restart.ball).toMatchObject({
    cycle: 2, innings: 1, seq: final.ball.seq + 1, over_no: 1,
    batting_team_id: 'lions', batter_id: 'lions-1', bowler_id: 'tigers-8',
  });
  expect(await state()).toMatchObject({ status: 'live', target: null, cycle: 2, innings: 1 });
  expect(await sequences()).toEqual(Array.from({ length: restart.ball.seq - seq + 1 }, (_, i) => seq + i));
});

it('ends a chase on a winning extra without consuming a legal ball', async () => {
  await selectDelivery(d => d.extra_type === 'wide');
  await pool.query('UPDATE matches SET innings=2, target=1 WHERE id=$1', [id]);
  const { result, scoreboard } = await tick(id);
  expect(result).toEqual({ winner: 'tigers', result: 'won by 10 wickets' });
  expect(scoreboard).toMatchObject({ runs: 1, overs: '0.0', target: 1, required_rate: 0 });
  expect(await state()).toMatchObject({ status: 'intermission', legal_balls: 0 });
});

it('subtracts tick time and skips catch-up after an overrun', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const timers = vi.spyOn(globalThis, 'setTimeout');
  const stop = startSimulator(id);
  try {
    for (const [delay, elapsed] of [[2800, 120], [2680, 3500], [2800, 0]]) {
      await vi.waitFor(() => expect(timers).toHaveBeenCalledWith(expect.any(Function), delay), { interval: 0 });
      if (!elapsed) break;
      timers.mockClear();
      vi.advanceTimersByTime(delay + elapsed);
    }
  } finally {
    await stop();
    timers.mockRestore();
    vi.useRealTimers();
  }
  expect(await sequences()).toEqual([1, 2]);
});

it('runs the loop on an injected interval', async () => {
  const stop = startSimulator(id, 20);
  try {
    await vi.waitFor(async () => expect((await sequences()).length).toBeGreaterThanOrEqual(2));
  } finally {
    await stop();
  }
  const stopped = await sequences();
  await new Promise(resolve => setTimeout(resolve, 60));
  expect(await sequences()).toEqual(stopped);
});

it('limits every bowler to four nonconsecutive overs across full innings', async () => {
  // These deterministic cycles reach 120 legal balls without being bowled out.
  for (const cycle of [2, 3, 4]) {
    await pool.query(`UPDATE matches SET cycle=$2, status='live', innings=1,
      batting_team_id='tigers', bowling_team_id='lions', striker_id='tigers-1',
      non_striker_id='tigers-2', bowler_id='lions-8', target=NULL,
      over_no=1, ball_in_over=0, legal_balls=0, runs=0, wickets=0 WHERE id=$1`, [id, cycle]);
    const overs = new Map();
    let legal = 0;
    while (legal < 120) {
      const { ball } = await tick(id);
      expect(ball.innings).toBe(1);
      const prior = overs.get(ball.over_no);
      if (prior) expect(ball.bowler_id).toBe(prior);
      expect(ball.bowler_id).not.toBe(overs.get(ball.over_no - 1));
      overs.set(ball.over_no, ball.bowler_id);
      if (ball.legal) legal++;
    }
    expect(overs.size).toBe(20);
    const bowlers = [...overs.values()];
    for (const bowler of new Set(bowlers)) {
      expect(bowlers.filter(b => b === bowler).length).toBeLessThanOrEqual(4);
    }
  }
}, 30000);

it.each([17, 18, 19, 20])('replaces an exhausted legacy bowler mid-over %i', async over => {
  await pool.query(`UPDATE matches SET over_no=$2, legal_balls=($2-1)*6+3,
    ball_in_over=3, bowler_id=$3 WHERE id=$1`, [id, over, 'lions-' + (over - 9)]);
  const { ball } = await tick(id);
  expect(ball.bowler_id).toBe(over % 2 ? 'lions-6' : 'lions-7');
  expect((await state()).bowler_id).toBe(ball.bowler_id);
});

import { createHash } from 'node:crypto';
import { enqueueCommentary } from './commentary.js';
import { pool, transaction } from './db.js';
import { broadcast, messages } from './hub.js';
import { notifyEvent } from './push.js';
import { scoreOver } from './predictions.js';
import { inningsOver, isLegal, matchResult, oversString, requiredRate, runRate } from './score.js';

// A counter-based draw lets the database cursor fully determine the next ball.
function draw({ cycle, next_seq }) {
  const bytes = createHash('sha256').update(`${cycle}:${next_seq}`).digest();
  return bytes.readUInt32BE(0) / 2 ** 32;
}

export function nextDelivery(state, rng = () => draw(state)) {
  const roll = rng() * 100;
  const extra_type = roll < 3 ? 'wide' : roll < 5 ? 'noball' : null;
  const legal = isLegal(extra_type);
  const is_wicket = legal && roll < 10;
  // Cumulative cutoffs for 0 through 6. Extras and wickets score no bat runs.
  const batter_runs = [38, 70, 81, 83, 94, 94.5, 100].findIndex(limit => roll < limit);
  return { batter_runs, extra_type, extra_runs: legal ? 0 : 1, is_wicket, legal };
}

function startInnings(state, innings) {
  // At cycle rollover the chasing side is already the new opening side.
  const batting = innings === 2 ? state.bowling_team_id : state.batting_team_id;
  const bowling = innings === 2 ? state.batting_team_id : state.bowling_team_id;
  Object.assign(state, {
    status: 'live', innings, cycle: state.cycle + (innings === 1 ? 1 : 0),
    target: innings === 2 ? state.runs + 1 : null,
    batting_team_id: batting, bowling_team_id: bowling,
    striker_id: `${batting}-1`, non_striker_id: `${batting}-2`, bowler_id: `${bowling}-8`,
    runs: 0, wickets: 0, legal_balls: 0, over_no: 1, ball_in_over: 0,
  });
}

function swapStrike(state) {
  [state.striker_id, state.non_striker_id] = [state.non_striker_id, state.striker_id];
}

// Keep the original first 16 overs so any existing innings can resume
// without a new rotation colliding with the overs already bowled.
function bowlerFor(team, over) {
  const player = over <= 16 ? 8 + (over - 1) % 4 : 6 + (over - 17) % 2;
  return team + '-' + player;
}

function applyDelivery(state, delivery) {
  state.runs += delivery.batter_runs + delivery.extra_runs;
  if (delivery.legal) {
    state.legal_balls++;
    state.ball_in_over++;
  }
  if (delivery.is_wicket) state.wickets++;

  const scoreboard = {
    runs: state.runs, wickets: state.wickets, overs: oversString(state.legal_balls),
    run_rate: runRate(state.runs, state.legal_balls), target: state.target,
    required_rate: requiredRate(state.target, state.runs, state.legal_balls),
  };

  if (inningsOver(state)) {
    if (state.innings === 1) startInnings(state, 2);
    else {
      state.status = 'intermission';
      state.ball_in_over = state.legal_balls % 6;
    }
    return scoreboard;
  }

  if (delivery.is_wicket) state.striker_id = `${state.batting_team_id}-${state.wickets + 2}`;
  if (delivery.batter_runs % 2) swapStrike(state);
  if (state.ball_in_over === 6) {
    swapStrike(state);
    state.over_no++;
    state.bowler_id = bowlerFor(state.bowling_team_id, state.over_no);
    state.ball_in_over = 0;
  }
  return scoreboard;
}

async function saveMatch(client, state) {
  await client.query(`
    UPDATE matches SET status=$2, cycle=$3, batting_team_id=$4, bowling_team_id=$5,
      innings=$6, over_no=$7, ball_in_over=$8, runs=$9, wickets=$10, legal_balls=$11,
      target=$12, striker_id=$13, non_striker_id=$14, bowler_id=$15,
      next_seq=next_seq+1, updated_at=clock_timestamp()
    WHERE id=$1`, [
    state.id, state.status, state.cycle, state.batting_team_id, state.bowling_team_id,
    state.innings, state.over_no, state.ball_in_over, state.runs, state.wickets,
    state.legal_balls, state.target, state.striker_id, state.non_striker_id, state.bowler_id,
  ]);
}

const resumeAt = "updated_at + interval '20 seconds'";

export async function tick(matchId, { manual = false } = {}) {
  const outcome = await transaction(async client => {
    const { rows: [state] } = await client.query(`
      SELECT *, clock_timestamp() < ${resumeAt} AS within_break
      FROM matches WHERE id=$1 FOR UPDATE`, [matchId]);
    if (!state) throw Object.assign(new Error('Unknown match'), { status: 404 });
    if (state.status === 'intermission') {
      if (manual || state.within_break) return null;
      startInnings(state, 1);
    }

    // A legacy row may already point at a specialist's fifth over.
    state.bowler_id = bowlerFor(state.bowling_team_id, state.over_no);
    const delivery = nextDelivery(state);
    // Keep the delivered ball's participants and position across innings changes.
    const before = { ...state };
    const scoreboard = applyDelivery(state, delivery);
    const { rows: [row] } = await client.query(`
      INSERT INTO balls (
        match_id, cycle, seq, innings, over_no, ball_in_over,
        batter_id, bowler_id, batting_team_id, batter_runs, extra_type, extra_runs,
        is_wicket, legal, score_after, wickets_after, overs_after, created_at
      ) VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,clock_timestamp()
      ) RETURNING *,
        (SELECT name FROM players WHERE id=balls.batter_id) AS batter,
        (SELECT name FROM players WHERE id=balls.bowler_id) AS bowler`, [
      matchId, before.cycle, before.next_seq, before.innings, before.over_no,
      before.ball_in_over + Number(delivery.legal), before.striker_id, before.bowler_id,
      before.batting_team_id, delivery.batter_runs, delivery.extra_type, delivery.extra_runs,
      delivery.is_wicket, delivery.legal, scoreboard.runs, scoreboard.wickets, scoreboard.overs,
    ]);
    if (before.ball_in_over === 0) {
      await client.query(`
        UPDATE predictions SET status='locked'
        WHERE match_id=$1 AND cycle=$2 AND innings=$3 AND over_no=$4 AND status='open'`,
      [matchId, before.cycle, before.innings, before.over_no]);
    }
    await saveMatch(client, state);
    const { batter, bowler, ...ball } = row;
    ball.seq = Number(ball.seq);
    const inningsEnded = state.innings !== ball.innings || state.status === 'intermission';
    const over = ball.ball_in_over === 6 || inningsEnded
      ? await scoreOver(client, ball, inningsEnded) : null;
    return { ball, scoreboard, result: matchResult(state), batter, bowler, over, inningsEnded };
  });
  if (!outcome) return null;

  // Both the timer and admin route publish only after transaction() commits.
  const { ball, scoreboard, result, batter, bowler, over, inningsEnded } = outcome;
  broadcast(matchId, messages.ball(ball, batter, bowler, scoreboard));
  if (over) {
    broadcast(matchId, messages.overScored(ball.cycle, ball.innings, ball.over_no, over.runs, over.bucket), ball.seq);
    broadcast(matchId, messages.leaderboard(ball.cycle, over.rows), ball.seq);
  }
  if (result) broadcast(matchId, messages.matchEnd(ball.cycle, result), ball.seq);
  notifyEvent(matchId, { ball: { ...ball, batter }, scoreboard, result, inningsEnded });
  enqueueCommentary({ ...ball, batter, bowler });
  return { ball, scoreboard, result };
}

export function startSimulator(matchId, intervalMs = 2800) {
  let timer;
  let stopped = false;

  async function schedule(checkBreak, elapsed = 0) {
    let delay = elapsed < intervalMs ? intervalMs - elapsed : intervalMs;
    if (checkBreak) {
      const { rows: [pause] } = await pool.query(`
        SELECT EXTRACT(EPOCH FROM (${resumeAt} - clock_timestamp())) * 1000 AS remaining
        FROM matches WHERE id=$1 AND status='intermission'`, [matchId]);
      if (pause) delay = Math.max(0, Math.ceil(pause.remaining));
    }
    if (!stopped) {
      timer = setTimeout(() => {
        pending = run();
      }, delay);
    }
  }

  async function run() {
    const started = performance.now();
    try {
      const outcome = await tick(matchId);
      await schedule(!outcome || outcome.result, performance.now() - started);
    } catch (error) {
      console.error('Simulator tick failed', error);
      await schedule(false);
    }
  }

  let pending = schedule(true).catch(error => {
    console.error('Simulator startup failed', error);
    return schedule(false);
  });
  return () => {
    stopped = true;
    clearTimeout(timer);
    return pending;
  };
}

import { pool } from './db.js';
import { generate } from './ai.js';
import { rephrase } from './grounding.js';
import { broadcast, hasClients, messages } from './hub.js';

export function createCommentaryLog(log = console.warn) {
  const counts = new Map();
  function summarize() {
    log('Commentary counts', Object.fromEntries(counts));
    counts.clear();
  }
  return (model, reason) => {
    if (!counts.size) setTimeout(summarize, 60_000).unref();
    const key = model + '/' + reason;
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    if (count === 1 && reason !== 'success') log('Commentary fallback', { model, reason });
  };
}

const commentaryLog = createCommentaryLog();
const primary = process.env.LLM_MODEL ?? 'gemma-4-26b-a4b-it';

const extraTypes = { wide: 'wide', noball: 'no ball', bye: 'bye', legbye: 'leg bye' };

function delivery({ seq, batter, bowler, is_wicket, extra_type, extra_runs, batter_runs }) {
  function choose(vocabulary, ...lines) {
    // Keep the model fact stable while rotating templates by delivery sequence.
    const fact = is_wicket || extra_type ? lines[0] : lines[2];
    return { fact, template: lines[Number(seq) % lines.length], vocabulary };
  }
  if (is_wicket) return choose('wicket dismisses dismissed out gets removes falls takes strikes gone',
    `${bowler} dismisses ${batter}!`, `${batter} is out to ${bowler}!`,
    `Wicket for ${bowler}! ${batter} is gone.`,
    `Gone! ${bowler} gets ${batter}.`, `That's the end of ${batter}'s innings! ${bowler} strikes.`);
  if (extra_type) {
    const type = extraTypes[extra_type];
    const runs = `${extra_runs} extra run${extra_runs === 1 ? '' : 's'}`;
    return choose('concedes bowls delivers sends gives away adds called ruled goes down as costing costs',
      `${bowler} bowls a ${type}, ${runs}.`, `${runs} as ${bowler} delivers a ${type}.`,
      `A ${type} from ${bowler} adds ${runs}.`,
      `Called a ${type}! ${bowler} concedes ${runs}.`,
      `${bowler} gives away ${runs} with a ${type}.`);
  }
  if (!batter_runs) return choose('dot ball delivery no run runs keeps quiet scores bowls faces holds scoreless',
    `Dot ball from ${bowler} to ${batter}.`, `${bowler} keeps ${batter} quiet. No run.`,
    `${batter} faces ${bowler} for no run.`,
    `Nothing for ${batter} this time! A dot from ${bowler}.`,
    `${bowler} to ${batter} — no change to the score.`);
  const runs = `${batter_runs} run${batter_runs === 1 ? '' : 's'}`;
  const scoring = 'run runs off takes gets adds earns scores picks up collects makes finds hits';
  if (batter_runs === 4 || batter_runs === 6) {
    const shot = batter_runs === 4 ? 'finds the boundary' : 'clears the ropes';
    return choose(scoring + (batter_runs === 4 ? ' boundary' : ' ropes clears') + ' smashes strikes blasts cracks slams belts',
      `${batter} ${shot} for ${runs} off ${bowler}!`,
      `${runs} off ${bowler} as ${batter} ${shot}!`,
      `${batter} hits ${runs} off ${bowler}!`,
      `${bowler} to ${batter}: ${runs}!`,
      `${bowler} concedes ${runs}! ${batter} ${shot}.`);
  }
  return choose(scoring, `${batter} takes ${runs} off ${bowler}.`,
    `${runs} for ${batter} off ${bowler}.`, `${batter} picks up ${runs} from ${bowler}.`,
    `${bowler} to ${batter}, ${runs}.`,
    `The score moves on as ${batter} collects ${runs} off ${bowler}.`);
}

export function template(ball) {
  return delivery(ball).template;
}

// A name and vocabulary match alone cannot prove a wicket or a dot.
function hasOutcome(ball, text) {
  const words = text.replace(ball.batter, '').replace(ball.bowler, '').toLowerCase();
  if (ball.is_wicket) return /\b(wicket|dismisses|removes|gets)\b/.test(words);
  if (ball.extra_type) {
    return words.includes(extraTypes[ball.extra_type]);
  }
  return ball.batter_runs > 0 || /\b(dot|no runs?|scoreless)\b/.test(words);
}

async function storeLine(ball, text, source, model = null) {
  const { match_id, seq } = ball;
  const { rowCount } = await pool.query(`
    UPDATE balls SET commentary=$3, commentary_source=$4, commentary_model=$5
    WHERE match_id=$1 AND seq=$2 AND commentary IS NULL`, [match_id, seq, text, source, model]);
  if (rowCount) broadcast(match_id, messages.commentary(Number(seq), text, source), Number(seq));
}

export function createCommentaryQueue({ connected = hasClients, write = storeLine, llm, onResult = commentaryLog } = {}) {
  const waiting = [];
  let active = 0;

  async function run(ball) {
    const { fact, vocabulary, template: fallbackText } = delivery(ball);
    const priority = ball.is_wicket || [4, 6].includes(ball.batter_runs);
    const names = ball.extra_type ? [ball.bowler] : [ball.batter, ball.bowler];
    const expires = new Date(ball.created_at).getTime() + 10_000;
    const skipReason = () => {
      if (!Number.isFinite(expires) || Date.now() >= expires) return 'stale';
      return connected(ball.match_id) ? null : 'empty_room';
    };
    async function attempt(route) {
      const line = await rephrase('commentary', fact, names, vocabulary, llm, {
        route, skipReason, priority, expires, onMiss: onResult,
      });
      if (!line || hasOutcome(ball, line.text)) return line;
      onResult(line.model, 'validation');
      return null;
    }
    let line;
    try {
      const reason = skipReason();
      if (reason) onResult(primary, reason);
      else {
        const nvidia = (llm ?? generate).nvidia;
        if (nvidia) line = await attempt('nvidia');
        if (!line && (!nvidia || !skipReason())) line = await attempt('primary');
      }
      if (!line && !skipReason()) line = await attempt('backup');
      if (!line && !skipReason()) line = await attempt('flash');
    } catch {
      onResult(primary, 'routing_error');
      line = null;
    }
    if (line && Date.now() < expires) {
      await write(ball, line.text, 'llm', line.model);
      onResult(line.model, 'success');
    } else {
      if (line) onResult(line.model, 'timeout');
      await write(ball, fallbackText, 'template');
    }
  }

  function failed() {
    console.error('Commentary storage failed');
  }

  function start(ball) {
    active++;
    run(ball).catch(failed).finally(() => {
      active--;
      if (waiting.length) start(waiting.shift());
    });
  }

  return ball => {
    const empty = !connected(ball.match_id);
    if (empty || waiting.length >= 200) {
      onResult(primary, empty ? 'empty_room' : 'queue_full');
      write(ball, template(ball), 'template').catch(failed);
    } else if (active < 4) start(ball);
    else waiting.push(ball);
  };
}

export const enqueueCommentary = createCommentaryQueue();

// Finish deliveries left between COMMIT and the asynchronous write on restart.
// Snapshot the upper bound before accepting new deliveries.
export async function recoverCommentary() {
  const { rows: [{ last }] } = await pool.query('SELECT max(id) AS last FROM balls');
  let after = 0;
  while (last) {
    const { rows } = await pool.query(`
      SELECT b.*, batter.name AS batter, bowler.name AS bowler
      FROM balls b JOIN players batter ON batter.id=b.batter_id
      JOIN players bowler ON bowler.id=b.bowler_id
      WHERE b.id>$1 AND b.id<=$2 AND b.commentary IS NULL
      ORDER BY b.id LIMIT 200`, [after, last]);
    if (!rows.length) break;
    for (const ball of rows) {
      commentaryLog(primary, 'startup_recovery');
      await storeLine(ball, template(ball), 'template');
    }
    after = rows.at(-1).id;
  }
}

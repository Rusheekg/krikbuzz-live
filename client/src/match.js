// Pure helpers for the match screen: team identity, hero figures, ball chips and
// feed grouping. No DOM or network access here.

const KNOWN_TONES = { lions: 'amber', tigers: 'coral' };
const TONES = ['amber', 'coral'];
const INNINGS_BALLS = 120;

// Both teams in a fixed order (by name), each with its colour tone. The order never
// follows who is batting, so a team never jumps rows between innings.
export function teamsInOrder(match) {
  const teams = [
    { id: match.batting_team_id, name: match.batting_team },
    { id: match.bowling_team_id, name: match.bowling_team },
  ].sort((a, b) => String(a.name).localeCompare(String(b.name)) || String(a.id).localeCompare(String(b.id)));
  let tones = teams.map((t, i) => KNOWN_TONES[t.id] ?? TONES[i]);
  if (tones[0] === tones[1]) tones = TONES;
  return teams.map((t, i) => ({ ...t, tone: tones[i] }));
}

// Who bats in (cycle, innings), anchored on one match snapshot. Within a cycle the
// sides alternate, and the chasing side opens the next cycle.
export function battingTeamId(anchor, cycle, innings) {
  const [a, b] = [anchor.batting_team_id, anchor.bowling_team_id];
  const other = t => (t === a ? b : a);
  const firstOfAnchor = anchor.innings === 1 ? a : b;
  const first = Math.abs(cycle - anchor.cycle) % 2 === 0 ? firstOfAnchor : other(firstOfAnchor);
  return innings === 1 ? first : other(first);
}

export function legalFromOvers(overs) {
  const [done, part] = String(overs ?? '0.0').split('.').map(Number);
  return (done || 0) * 6 + (part || 0);
}


// "Match over: X won by ..." from the two innings scores, for when no match_end message was seen.
export function resultFromScores(teams) {
  const first = teams.find(t => t.score?.innings === 1);
  const second = teams.find(t => t.score?.innings === 2);
  if (!first || !second || second.score.wickets == null) return null;
  const n = (k, word) => `${k} ${word}${k === 1 ? '' : 's'}`;
  if (second.score.runs > first.score.runs) return `Match over: ${second.name} won by ${n(10 - second.score.wickets, 'wicket')}.`;
  if (second.score.runs < first.score.runs) return `Match over: ${first.name} won by ${n(first.score.runs - second.score.runs, 'run')}.`;
  return 'Match over: tied.';
}

export const rate = n => (n == null ? '–' : n.toFixed(2));

// Runs needed, balls left and the asking rate for an active chase.
export function chaseOf(scoreboard) {
  if (!scoreboard || scoreboard.target == null) return null;
  return {
    target: scoreboard.target,
    need: Math.max(0, scoreboard.target - scoreboard.runs),
    ballsLeft: Math.max(0, INNINGS_BALLS - legalFromOvers(scoreboard.overs)),
    rrr: scoreboard.required_rate,
  };
}

// Everything the hero and the sticky bar show, from the live feed (freshest score)
// and the state snapshot (batters, bowler, other innings).
// A snapshot older than the score is kept on screen (same cycle and innings) until
// `expired` says it has been behind too long; then the tables are dropped.
export function heroModel(match, feed, state, expired = false) {
  const s = feed.scoreboard;
  const meta = feed.scoreMeta;
  if (!s || !meta) return null;
  const battingId = battingTeamId(match, meta.cycle, meta.innings);
  const sameCycle = state && state.cycle === meta.cycle;
  const scores = {};
  if (sameCycle) for (const row of state.innings_scores) scores[row.team_id] = row;
  scores[battingId] = { innings: meta.innings, runs: s.runs, wickets: s.wickets, overs: s.overs };
  const teams = teamsInOrder(match);
  const fielding = teams.find(t => t.id !== battingId);
  if (meta.innings === 2 && s.target != null && fielding && !scores[fielding.id]) {
    scores[fielding.id] = { innings: 1, runs: s.target - 1, wickets: null, overs: null };
  }
  const current = sameCycle && state.status === 'live' && state.innings === meta.innings
    && (state.latest_seq === feed.scoreSeq || !expired);
  const lastSix = feed.balls.filter(b => b.cycle === meta.cycle && b.innings === meta.innings).slice(-6);
  return {
    cycle: meta.cycle,
    innings: meta.innings,
    ended: Boolean(feed.ended),
    batting: teams.find(t => t.id === battingId) ?? { id: battingId, name: '', tone: 'amber' },
    teams: teams.map(t => ({ ...t, batting: !feed.ended && t.id === battingId, score: scores[t.id] ?? null })),
    scoreboard: s,
    chase: feed.ended ? null : chaseOf(s),
    batters: current ? state.batters : null,
    bowler: current ? state.bowler : null,
    lastSix,
    loadingBalls: feed.lastSeq < feed.scoreSeq,
  };
}

// The short marker and spoken label for one delivery. Wickets get their own square
// "W" marker and label, so nothing relies on colour alone.
export function ballChip(b) {
  const total = b.batter_runs + b.extra_runs;
  const runs = n => `${n} run${n === 1 ? '' : 's'}`;
  if (b.is_wicket) return { kind: 'wicket', text: 'W', label: 'Wicket' };
  if (b.extra_type === 'wide') return { kind: 'extra', text: total > 1 ? `${total}wd` : 'wd', label: `Wide, ${runs(total)}` };
  if (b.extra_type === 'noball') return { kind: 'extra', text: total > 1 ? `${total}nb` : 'nb', label: `No ball, ${runs(total)}` };
  if (b.batter_runs === 6) return { kind: 'six', text: '6', label: 'Six' };
  if (b.batter_runs === 4) return { kind: 'four', text: '4', label: 'Four' };
  if (total === 0) return { kind: 'dot', text: '0', label: 'Dot ball' };
  return { kind: 'run', text: String(total), label: runs(total) };
}

// A live ball worth a moment of attention: wickets and boundaries only.
export function momentOf(message) {
  if (message.is_wicket) return 'wicket';
  if (message.batter_runs === 6) return 'six';
  if (message.batter_runs === 4) return 'four';
  return null;
}

// Newest first: innings, then overs, then balls. The oldest over may be cut off by
// the feed window, so its run total is only shown when its first ball is held.
export function groupFeed(balls) {
  const groups = [];
  for (const b of [...balls].reverse()) {
    let inn = groups.at(-1);
    if (!inn || inn.cycle !== b.cycle || inn.innings !== b.innings) {
      inn = { key: `${b.cycle}-${b.innings}`, cycle: b.cycle, innings: b.innings, overs: [] };
      groups.push(inn);
    }
    let over = inn.overs.at(-1);
    if (!over || over.over_no !== b.over_no) {
      over = { key: `${b.cycle}-${b.innings}-${b.over_no}`, over_no: b.over_no, bowler: b.bowler, balls: [], runs: 0, wickets: 0, legal: 0 };
      inn.overs.push(over);
    }
    over.balls.push(b);
    over.runs += b.batter_runs + b.extra_runs;
    if (b.is_wicket) over.wickets++;
    if (b.legal) over.legal++;
  }
  for (const inn of groups) {
    for (const over of inn.overs) {
      const first = over.balls.at(-1);
      over.whole = first.legal ? first.ball_in_over === 1 : first.ball_in_over === 0;
    }
  }
  return groups;
}

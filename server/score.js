export const buckets = Object.freeze(['0-5', '6-10', '11+']);
export const inningsBalls = 20 * 6;

export function isLegal(extraType) {
  return extraType !== 'wide' && extraType !== 'noball';
}

export function oversString(legalBalls) {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

export function runRate(runs, legalBalls) {
  return legalBalls === 0 ? 0 : runs * 6 / legalBalls;
}

export function requiredRate(target, runs, legalBalls) {
  if (target == null) return null;
  if (runs >= target) return 0;
  if (legalBalls >= inningsBalls) return null;
  return (target - runs) * 6 / (inningsBalls - legalBalls);
}

export function bucketOf(overRuns) {
  if (overRuns <= 5) return buckets[0];
  if (overRuns <= 10) return buckets[1];
  return buckets[2];
}

export function pointsFor(predicted, actual) {
  const distance = Math.abs(buckets.indexOf(predicted) - buckets.indexOf(actual));
  return [10, 3, 0][distance];
}

export function inningsOver(state) {
  return state.wickets >= 10 || state.legal_balls >= inningsBalls ||
    (state.innings === 2 && state.target != null && state.runs >= state.target);
}

export function matchResult(state) {
  if (state.innings !== 2 || !inningsOver(state)) return null;
  if (state.runs >= state.target) {
    const wickets = 10 - state.wickets;
    return { winner: state.batting_team_id, result: `won by ${wickets} wicket${wickets === 1 ? '' : 's'}` };
  }
  const runs = state.target - 1 - state.runs;
  if (runs === 0) return { winner: null, result: 'tie' };
  return { winner: state.bowling_team_id, result: `won by ${runs} run${runs === 1 ? '' : 's'}` };
}

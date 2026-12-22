// Pure helpers and reducer for the live feed. No DOM or network access here.
export const INITIAL_BALLS = 30; // history loaded on first connect
export const FEED_LIMIT = 60; // balls kept on screen
export const PAGE_SIZE = 500; // REST page size (server maximum)

export function initialSince(latestSeq) {
  return Math.max(0, latestSeq - INITIAL_BALLS);
}

const oversString = legalBalls => `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;

export function scoreboardFromMatch(m) {
  const left = 120 - m.legal_balls;
  const required = m.target == null ? null
    : m.runs >= m.target ? 0
    : left <= 0 ? null
    : ((m.target - m.runs) * 6) / left;
  return {
    runs: m.runs, wickets: m.wickets, overs: oversString(m.legal_balls),
    run_rate: m.legal_balls ? (m.runs * 6) / m.legal_balls : 0,
    target: m.target ?? null, required_rate: required,
  };
}

// Normalises a WebSocket ball message or a REST ball row into one feed item.
export function toFeedBall(b) {
  return {
    seq: Number(b.seq), cycle: b.cycle, innings: b.innings, over_no: b.over_no,
    ball_in_over: b.ball_in_over, batter: b.batter, bowler: b.bowler,
    batter_runs: b.batter_runs, extra_type: b.extra_type, extra_runs: b.extra_runs,
    is_wicket: b.is_wicket, legal: b.legal,
  };
}

export function ballLabel(b) {
  const n = b.legal ? b.ball_in_over : Math.min(b.ball_in_over + 1, 6);
  return `${b.over_no - 1}.${n}`;
}

export function ballOutcome(b) {
  if (b.is_wicket) return { text: 'Wicket', tone: 'wicket' };
  if (b.extra_type === 'wide') return { text: `Wide +${b.extra_runs}`, tone: 'extra' };
  if (b.extra_type === 'noball') return { text: `No ball +${b.extra_runs}`, tone: 'extra' };
  if (b.batter_runs === 4) return { text: 'Four', tone: 'boundary' };
  if (b.batter_runs === 6) return { text: 'Six', tone: 'boundary' };
  if (b.batter_runs === 0) return { text: 'Dot ball', tone: 'dot' };
  return { text: `${b.batter_runs} run${b.batter_runs === 1 ? '' : 's'}`, tone: 'run' };
}

export const emptyFeed = { balls: [], lastSeq: 0, cycle: null, scoreboard: null, scoreSeq: 0, scoreMeta: null, ended: null };

function withBall(state, ball, scoreboard) {
  if (ball.seq <= state.lastSeq) return state; // replay and live overlap
  const fresh = state.cycle != null && ball.cycle > state.cycle;
  const balls = [...(fresh ? [] : state.balls), ball].slice(-FEED_LIMIT);
  const next = { ...state, balls, lastSeq: ball.seq, cycle: ball.cycle, ended: fresh ? null : state.ended };
  if (scoreboard && ball.seq > state.scoreSeq) {
    next.scoreboard = scoreboard;
    next.scoreSeq = ball.seq;
    next.scoreMeta = { cycle: ball.cycle, innings: ball.innings };
  }
  return next;
}

export function feedReducer(state, action) {
  switch (action.type) {
    case 'init': {
      const { match } = action;
      return {
        ...emptyFeed, lastSeq: initialSince(match.latest_seq), cycle: match.cycle,
        scoreboard: scoreboardFromMatch(match), scoreSeq: match.latest_seq,
        scoreMeta: { cycle: match.cycle, innings: match.innings },
        ended: match.status === 'intermission' ? { cycle: match.cycle, winner: undefined, result: null } : null,
      };
    }
    case 'ball': {
      const { type, scoreboard, ...rest } = action.message;
      return withBall(state, toFeedBall(rest), scoreboard);
    }
    case 'rows':
      return action.rows.reduce((s, row) => withBall(s, toFeedBall(row)), state);
    case 'refresh': // authoritative state after paging over a long gap
      return { ...state, scoreboard: scoreboardFromMatch(action.match), scoreSeq: action.match.latest_seq,
        scoreMeta: { cycle: action.match.cycle, innings: action.match.innings } };
    case 'match_end':
      return { ...state, ended: { cycle: action.message.cycle, winner: action.message.winner, result: action.message.result } };
    default:
      return state;
  }
}

// Who is batting in (cycle, innings), anchored on one match snapshot. Within a
// cycle the sides alternate, and the chasing side opens the next cycle.
export function battingTeamName(anchor, cycle, innings) {
  const [a, b] = [anchor.batting_team, anchor.bowling_team];
  const firstOfAnchor = anchor.innings === 1 ? a : b;
  const otherOf = t => (t === a ? b : a);
  const first = (cycle - anchor.cycle) % 2 === 0 ? firstOfAnchor : otherOf(firstOfAnchor);
  return innings === 1 ? first : otherOf(first);
}

import { legalFromOvers } from './match.js';
// Last public scoreboard this device saw, kept only to show when the network is gone.
// Public score data only: never auth, chat, Ask or predictions.
const KEY = 'krikbuzz.lastScores';

export function saveScores(matches) {
  try { localStorage.setItem(KEY, JSON.stringify({ at: Date.now(), matches })); } catch { /* storage blocked or full */ }
}

export function loadScores() {
  try {
    const { at, matches } = JSON.parse(localStorage.getItem(KEY));
    return typeof at === 'number' && Array.isArray(matches) ? { at, matches } : null;
  } catch {
    return null;
  }
}

const stateKey = id => `krikbuzz.lastState.${id}`;

export function saveState(matchId, state) {
  try { localStorage.setItem(stateKey(matchId), JSON.stringify({ at: Date.now(), state })); } catch { /* storage blocked or full */ }
}

export function loadState(matchId) {
  try {
    const { at, state } = JSON.parse(localStorage.getItem(stateKey(matchId)));
    return typeof at === 'number' && state ? { at, state } : null;
  } catch {
    return null;
  }
}


// One consistent scorecard from the newest saved data. The saved state carries the score
// and the batters together, so it wins unless the match list saw a later ball.
export function offlineSnapshot(listMatch, listAt, saved) {
  const d = saved?.state;
  if (!d || (listMatch.latest_seq ?? 0) > d.latest_seq) return { match: listMatch, at: listAt, batters: [], bowler: null };
  const row = [...d.innings_scores].reverse().find(r => r.innings === d.innings) ?? d.innings_scores.at(-1);
  const first = d.innings_scores.find(r => r.innings === 1);
  if (!row) return { match: listMatch, at: saved.at, batters: d.batters, bowler: d.bowler };
  const other = row.team_id === listMatch.batting_team_id ? listMatch.bowling_team_id : listMatch.batting_team_id;
  const teams = { [listMatch.batting_team_id]: listMatch.batting_team, [listMatch.bowling_team_id]: listMatch.bowling_team };
  const match = {
    ...listMatch, status: d.status, cycle: d.cycle, innings: d.innings, latest_seq: d.latest_seq,
    batting_team_id: row.team_id, bowling_team_id: other, batting_team: teams[row.team_id], bowling_team: teams[other],
    runs: row.runs, wickets: row.wickets, legal_balls: legalFromOvers(row.overs),
    target: d.innings === 2 && first ? first.runs + 1 : null,
  };
  return { match, at: saved.at, batters: d.batters, bowler: d.bowler };
}

export const offlineLabel = at =>
  `Offline, last updated ${new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;

export function registerServiceWorker() {
  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => {}));
  }
}

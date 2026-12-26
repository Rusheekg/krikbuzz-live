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

export const offlineLabel = at =>
  `Offline, last updated ${new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;

export function registerServiceWorker() {
  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => {}));
  }
}

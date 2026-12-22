// Login state lives outside React so the API layer can clear it on a 401 without
// touching the live match view. Tokens and passwords are never logged.
import { useSyncExternalStore } from 'react';

export const AUTH_KEY = 'krikbuzz.auth';

function readStored() {
  try {
    const raw = localStorage.getItem(AUTH_KEY);
    if (!raw) return null;
    const { token, user } = JSON.parse(raw);
    return typeof token === 'string' && token && user && typeof user.name === 'string' ? { token, user } : null;
  } catch {
    return null;
  }
}

function writeStored(auth) {
  try {
    if (auth) localStorage.setItem(AUTH_KEY, JSON.stringify({ token: auth.token, user: auth.user }));
    else localStorage.removeItem(AUTH_KEY);
  } catch { /* storage may be blocked; the session still works in memory */ }
}

// panel: null | 'login' | 'signup'. expired: true after the server rejected our token.
let snapshot = { auth: readStored(), panel: null, expired: false };
const listeners = new Set();

function update(patch) {
  snapshot = { ...snapshot, ...patch };
  listeners.forEach(fn => fn());
}

export const getSnapshot = () => snapshot;
export const getToken = () => snapshot.auth?.token ?? null;

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function signIn({ token, user }) {
  const auth = { token, user };
  writeStored(auth);
  update({ auth, panel: null, expired: false });
}

export function signOut() {
  writeStored(null);
  update({ auth: null, expired: false });
}

// The server said our token is no good: forget it and ask for a new log in.
export function sessionExpired() {
  if (!snapshot.auth) return;
  writeStored(null);
  update({ auth: null, expired: true, panel: 'login' });
}

export function openPanel(panel) {
  update({ panel });
}

export function closePanel() {
  update({ panel: null });
}

if (typeof window !== 'undefined') {
  // Another tab logged in or out.
  window.addEventListener('storage', event => {
    if (event.key !== null && event.key !== AUTH_KEY) return;
    update({ auth: readStored(), expired: false });
  });
}

export function useAuthState() {
  return useSyncExternalStore(subscribe, getSnapshot);
}

export function useAuth() {
  const { auth } = useAuthState();
  return { user: auth?.user ?? null, token: auth?.token ?? null };
}

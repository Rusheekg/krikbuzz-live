import { getToken, sessionExpired } from './authStore.js';

export class ApiError extends Error {
  constructor(status, error, code) {
    super(error || `Request failed (${status})`);
    this.status = status; // 0 means the server could not be reached
    this.code = code ?? null;
  }
}

// One place for every REST call. The token is attached automatically when we have one.
// A 401 on a call that sent a token clears the stored login; nothing else is reset.
async function request(path, { method = 'GET', body, signal, auth = true } = {}) {
  const headers = { Accept: 'application/json' };
  const token = auth ? getToken() : null;
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(path, { method, signal, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new ApiError(0, 'Network error');
  }
  let data = null;
  try { data = await res.json(); } catch { /* empty or non-JSON body */ }
  if (!res.ok) {
    if (res.status === 401 && token && getToken() === token) sessionExpired();
    throw new ApiError(res.status, data?.error, data?.code);
  }
  return data;
}

const match = id => `/api/matches/${encodeURIComponent(id)}`;

export async function fetchMatches(signal) {
  return (await request('/api/matches', { signal, auth: false })).matches;
}

export function fetchBalls(matchId, since, limit, signal) {
  return request(`${match(matchId)}/balls?since=${since}&limit=${limit}`, { signal, auth: false });
}

export async function fetchState(matchId, signal) {
  return (await request(`${match(matchId)}/state`, { signal, auth: false })).state;
}

export const signup =body => request('/api/auth/signup', { method: 'POST', body, auth: false });
export const login = body => request('/api/auth/login', { method: 'POST', body, auth: false });

export async function fetchLeaderboard(matchId, signal) {
  return (await request(`${match(matchId)}/leaderboard`, { signal, auth: false })).leaderboard;
}
export async function fetchTarget(matchId, signal) {
  return (await request(`${match(matchId)}/prediction-target`, { signal, auth: false })).target;
}
export async function fetchMyPredictions(matchId, signal) {
  return (await request(`${match(matchId)}/predictions`, { signal })).predictions;
}
export async function postPrediction(matchId, body) {
  return (await request(`${match(matchId)}/predictions`, { method: 'POST', body })).prediction;
}
export async function fetchChat(matchId, signal) {
  return (await request(`${match(matchId)}/chat`, { signal, auth: false })).messages;
}
export async function postChat(matchId, text) {
  return (await request(`${match(matchId)}/chat`, { method: 'POST', body: { text } })).message;
}
export function postAsk(matchId, question) {
  return request(`${match(matchId)}/ask`, { method: 'POST', body: { question }, auth: false });
}

export const fetchPushKey = async signal => (await request('/api/push/key', { signal, auth: false })).publicKey;
export const savePushSubscription = sub => request('/api/push/subscribe', { method: 'POST', body: sub });
export const removePushSubscription = endpoint => request('/api/push/unsubscribe', { method: 'POST', body: { endpoint } });

export function socketUrl(matchId, since) {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/ws?matchId=${encodeURIComponent(matchId)}&since=${since}`;
}

export async function fetchSummary(matchId, signal) {
  return (await request(`${match(matchId)}/summary`, { signal, auth: false })).summary;
}

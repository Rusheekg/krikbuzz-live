async function getJson(path, signal) {
  const res = await fetch(path, { signal, headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`Request failed (${res.status})`);
  return res.json();
}

export async function fetchMatches(signal) {
  return (await getJson('/api/matches', signal)).matches;
}

export function fetchBalls(matchId, since, limit, signal) {
  return getJson(`/api/matches/${encodeURIComponent(matchId)}/balls?since=${since}&limit=${limit}`, signal);
}

export function socketUrl(matchId, since) {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/ws?matchId=${encodeURIComponent(matchId)}&since=${since}`;
}

import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import WebSocket from 'ws';

const base = process.env.BASE_URL || 'http://localhost:3000';
const path = '/api/matches/demo';
const clients = [];
const times = [];
const duplicates = [];
const gaps = [];
let failed = false;
let token;

async function api(route, body) {
  const response = await fetch(new URL(route, base), {
    method: body ? 'POST' : 'GET',
    signal: AbortSignal.timeout(10000),
    redirect: 'error',
    headers: {
      'Content-Type': 'application/json',
      ...(token && { Authorization: 'Bearer ' + token }),
    },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (response.status === 409 && data.error === 'intermission') return null;
  if (!response.ok) throw new Error();
  return data;
}

async function connect(client) {
  const url = new URL('/ws?matchId=demo&since=' + client.last, base);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(url, { handshakeTimeout: 10000 });
  client.socket = socket;
  socket.on('error', () => { failed = true; });
  socket.on('close', () => {
    if (client.socket === socket) failed = true;
  });
  socket.on('message', raw => {
    const now = performance.now();
    try {
      const { type, seq } = JSON.parse(raw);
      if (type !== 'ball') return;
      if (!Number.isSafeInteger(seq)) throw new Error();
      if (client.arrivals.has(seq)) return duplicates.push(seq);
      if (seq !== client.last + 1) gaps.push([client.last + 1, seq]);
      client.last = seq;
      // A broadcast can beat the POST response, including during a background tick.
      client.arrivals.set(seq, now);
    } catch {
      failed = true;
    }
  });
  await once(socket, 'open');
}

async function waitUntil(done, timeout) {
  const deadline = performance.now() + timeout;
  while (!done()) {
    if (performance.now() >= deadline || failed) throw new Error();
    await sleep(5);
  }
}

let expected = 0;
let since;
let stage = 'admin login (check BASE_URL and SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD)';
try {
  ({ token } = await api('/api/auth/login', {
    email: process.env.SEED_ADMIN_EMAIL, password: process.env.SEED_ADMIN_PASSWORD,
  }));
  stage = 'initial connection';
  since = (await api(path + '/state')).state.latest_seq;
  for (let i = 0; i < 50; i++) clients.push({ last: since, arrivals: new Map() });
  await Promise.all(clients.map(connect));

  stage = 'simulate';
  for (let i = 0; i < 20; i++) {
    await sleep(300);
    const deadline = performance.now() + 35000;
    let start, response;
    do {
      start = performance.now();
      if (start > deadline) throw new Error();
      response = await api(path + '/simulate', {});
      if (!response) await sleep(1000);
    } while (!response);
    const seq = Number(response.ball.seq);
    if (!Number.isSafeInteger(seq) || seq <= expected) throw new Error();
    expected = seq;
    await waitUntil(() => clients.every(c => c.arrivals.has(seq)), 3000);
    times.push(Math.max(...clients.map(c => c.arrivals.get(seq))) - start);
  }

  stage = 'replay';
  const group = clients.slice(0, 5);
  await Promise.all(group.map(async client => {
    const socket = client.socket;
    client.socket = null;
    socket.close();
    await once(socket, 'close');
  }));
  // Force a real gap using the next background tick after all five have closed.
  const before = (await api(path + '/state')).state.latest_seq;
  await waitUntil(() => clients[5].last > before, 35000);
  expected = clients[5].last;
  const start = performance.now();
  await Promise.all(group.map(connect));
  await waitUntil(() => clients.every(c => c.arrivals.has(expected)), 3000);
  const replay = Math.max(...group.map(c => c.arrivals.get(expected))) - start;
  console.log('5 reconnected, replay through seq', expected, 'in', replay.toFixed(1), 'ms');
  if (replay > 1000) failed = true;
  await sleep(200);
} catch {
  console.error('Load test failed during ' + stage);
  failed = true;
} finally {
  for (const client of clients) client.socket?.terminate();
  const end = Math.max(expected, ...clients.map(c => c.last));
  const missing = new Set();
  for (const client of clients) {
    for (let seq = since + 1; seq <= end; seq++) {
      if (!client.arrivals.has(seq)) missing.add(seq);
    }
  }
  times.sort((a, b) => a - b);
  const percentile = p => times[Math.ceil(times.length * p) - 1]?.toFixed(1) ?? 'n/a';
  console.log(times.length, 'deliveries (ms) p50', percentile(.5), 'p95', percentile(.95), 'max', percentile(1));
  console.log('Missing seqs', [...missing], 'duplicates', duplicates, 'order errors [expected, received]', gaps);
  if (failed || times.length !== 20 || times.at(-1) > 1000 || missing.size || duplicates.length || gaps.length) {
    process.exitCode = 1;
  }
}

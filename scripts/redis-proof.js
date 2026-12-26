// Two-instance proof for G1. Needs REDIS_URL and DATABASE_URL (migrated) in the environment/.env.
// Starts instance A (simulator on) and B (simulator off), connects one WebSocket to each,
// posts a chat through each instance, then checks both clients saw identical, gap-free balls
// and each chat exactly once. Never prints REDIS_URL. Run: node --import ./server/env.js scripts/redis-proof.js
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import WebSocket from 'ws';

const BALLS = Number(process.env.PROOF_BALLS ?? 8);
const ports = { A: 3101, B: 3102 };
if (!process.env.REDIS_URL) throw new Error('Set REDIS_URL');

const children = Object.entries(ports).map(([name, port]) => {
  const child = spawn(process.execPath, ['--import', './server/env.js', 'server/index.js'], {
    env: { ...process.env, PORT: String(port), LLM_PROVIDER: 'none', RUN_SIMULATOR: name === 'A' ? '1' : '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', d => process.stdout.write(`[${name}] ${d}`));
  child.stderr.on('data', d => process.stderr.write(`[${name}] ${d}`.replaceAll(process.env.REDIS_URL, '<redis>')));
  return child;
});
const stop = () => children.forEach(c => c.kill());
const fail = message => { console.error('PROOF FAILED:', message); stop(); process.exit(1); };
setTimeout(() => fail('timed out'), 120_000).unref();

const api = async (name, path, body, token) => {
  const response = await fetch(`http://127.0.0.1:${ports[name]}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
    body: body && JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${path} ${response.status}`);
  return response.json();
};

async function up(name) {
  for (let i = 0; i < 60; i++) {
    try { return await api(name, '/api/matches/demo/state'); } catch { await sleep(500); }
  }
  fail(`instance ${name} did not start`);
}

const states = [await up('A'), await up('B')];
const since = Number(states[0].state.latest_seq);
const clients = Object.fromEntries(Object.keys(ports).map(name => [name, { balls: [], chats: [] }]));
await Promise.all(Object.entries(clients).map(([name, client]) => new Promise(resolve => {
  const socket = new WebSocket(`ws://127.0.0.1:${ports[name]}/ws?matchId=demo&since=${since}`);
  socket.on('message', raw => {
    const event = JSON.parse(raw);
    if (event.type === 'ball') client.balls.push(event.seq);
    if (event.type === 'chat') client.chats.push(event.text);
  });
  socket.on('error', () => fail(`socket ${name}`));
  socket.on('close', (code, why) => console.log('socket', name, 'closed', code, String(why)));
  socket.on('open', resolve);
})));

const tag = randomUUID().slice(0, 8);
const { token } = await api('A', '/api/auth/signup', {
  email: `${tag}@example.test`, password: 'Proof1' + tag, name: 'proof' + tag,
});
await sleep(1000);
const sent = [`hello from A ${tag}`, `hello from B ${tag}`];
await api('A', '/api/matches/demo/chat', { text: sent[0] }, token);
await api('B', '/api/matches/demo/chat', { text: sent[1] }, token);

const deadline = Date.now() + 100_000;
while (Math.min(clients.A.balls.length, clients.B.balls.length) < BALLS && Date.now() < deadline) await sleep(250);
await sleep(1500); // let any duplicate arrive
stop();

const { A, B } = clients;
console.log('A balls', A.balls.join(','));
console.log('B balls', B.balls.join(','));
console.log('A chats', A.chats.length, 'B chats', B.chats.length);
const gapFree = list => list.every((seq, i) => i === 0 || seq === list[i - 1] + 1);
const checks = {
  'both received balls': A.balls.length >= BALLS && B.balls.length >= BALLS,
  'identical ball sequences': JSON.stringify(A.balls) === JSON.stringify(B.balls),
  'no gaps': gapFree(A.balls) && gapFree(B.balls),
  'no duplicate balls': new Set(A.balls).size === A.balls.length && new Set(B.balls).size === B.balls.length,
  'each chat once on each client': [A, B].every(c => sent.every(t => c.chats.filter(x => x === t).length === 1)),
};
for (const [name, ok] of Object.entries(checks)) console.log(ok ? 'PASS' : 'FAIL', name);
process.exit(Object.values(checks).every(Boolean) ? 0 : 1);

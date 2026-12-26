import { EventEmitter, once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import './testSchema.js';
import { createApp } from '../server/app.js';
import { createBus } from '../server/bus.js';
import { pool } from '../server/db.js';
import { attachHub, broadcast, messages } from '../server/hub.js';

// An in-memory stand-in for Redis: publish() echoes to every subscriber's 'message'.
function fakeRedis() {
  const sub = new EventEmitter();
  sub.subscribe = vi.fn(async () => {});
  sub.disconnect = vi.fn();
  const pub = new EventEmitter();
  pub.publish = vi.fn(async (channel, raw) => { sub.emit('message', channel, raw); return 1; });
  pub.disconnect = vi.fn();
  return { pub, sub };
}

const quiet = { error: vi.fn() };
let id, server, hub, bus, redis;

beforeEach(async () => {
  id = randomUUID();
  await pool.query(`
    INSERT INTO matches (id, status, cycle, batting_team_id, bowling_team_id, innings,
      over_no, ball_in_over, runs, wickets, legal_balls, striker_id, non_striker_id,
      bowler_id, next_seq, updated_at)
    VALUES ($1,'live',1,'tigers','lions',1,1,0,0,0,0,'tigers-1','tigers-2','lions-8',1,now())`, [id]);
  redis = fakeRedis();
  bus = createBus(redis.pub, redis.sub, quiet);
  server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  hub = attachHub(server, { bus });
});

afterEach(async () => {
  for (const socket of hub.clients) socket.terminate();
  await new Promise(resolve => hub.close(resolve));
  await new Promise(resolve => server.close(resolve));
});

async function connect() {
  const socket = new WebSocket(`ws://127.0.0.1:${server.address().port}/ws?matchId=${id}&since=0`);
  const received = [];
  socket.on('message', data => received.push(JSON.parse(data)));
  await once(socket, 'open');
  await vi.waitFor(() => expect(hub.clients.size).toBe(1));
  await new Promise(resolve => setTimeout(resolve, 100)); // replay finished, room live
  return { socket, received };
}

const chat = n => messages.chat(n, 'a', 'hi ' + n, '2026-01-01T00:00:00.000Z');

it('sends through Redis and delivers one copy locally', async () => {
  const client = await connect();
  broadcast(id, chat(1));
  await vi.waitFor(() => expect(client.received).toEqual([chat(1)]));
  expect(redis.pub.publish).toHaveBeenCalledTimes(1);
  expect(redis.pub.publish.mock.calls[0][0]).toBe('krikbuzz:events');
});

it('delivers an event published by another instance, and drops a duplicate ball', async () => {
  const client = await connect();
  const ball = { type: 'ball', seq: 1 };
  const raw = JSON.stringify({ matchId: id, message: ball });
  redis.sub.emit('message', 'krikbuzz:events', raw);
  redis.sub.emit('message', 'krikbuzz:events', raw);
  redis.sub.emit('message', 'krikbuzz:events', 'not json');
  redis.sub.emit('message', 'krikbuzz:events', JSON.stringify({ matchId: 'other-match', message: chat(9) }));
  await vi.waitFor(() => expect(client.received).toEqual([ball]));
  expect(quiet.error).toHaveBeenCalledWith('Ignoring malformed Redis event');
});

it('keeps seq ordering across the bus', async () => {
  const client = await connect();
  const send = (message, afterSeq) => redis.sub.emit('message', 'x', JSON.stringify({ matchId: id, message, afterSeq }));
  send({ type: 'ball', seq: 2 });
  send({ type: 'commentary', seq: 1, text: 't', source: 'template' }, 1);
  send({ type: 'ball', seq: 1 });
  await vi.waitFor(() => expect(client.received.map(m => m.type + m.seq)).toEqual(['ball1', 'commentary1', 'ball2']));
});

it('falls back to local delivery when Redis rejects the publish', async () => {
  const client = await connect();
  redis.pub.publish.mockRejectedValueOnce(new Error('down'));
  broadcast(id, chat(2));
  await vi.waitFor(() => expect(client.received).toEqual([chat(2)]));
});

it('makes clients resume from the database after Redis returns', async () => {
  const client = await connect();
  const closed = once(client.socket, 'close');
  redis.sub.emit('error', Object.assign(new Error('x'), { code: 'ECONNRESET' }));
  redis.sub.emit('error', new Error('again'));
  expect(quiet.error).toHaveBeenCalledTimes(1); // logged once per outage
  redis.sub.emit('ready');
  expect((await closed)[0]).toBe(1012);
  expect(redis.sub.subscribe).toHaveBeenCalledWith('krikbuzz:events');
});

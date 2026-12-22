import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import request from 'supertest';
import WebSocket from 'ws';
import './testSchema.js';
import { createApp } from '../server/app.js';
import { pool } from '../server/db.js';
import { attachHub, broadcast, messages } from '../server/hub.js';
import { startSimulator, tick } from '../server/sim.js';

let id, server, hub, url;

beforeEach(async () => {
  id = randomUUID();
  await pool.query(`
    INSERT INTO matches (id, status, cycle, batting_team_id, bowling_team_id, innings,
      over_no, ball_in_over, runs, wickets, legal_balls, striker_id, non_striker_id,
      bowler_id, next_seq, updated_at)
    VALUES ($1,'live',1,'tigers','lions',1,1,0,0,0,0,'tigers-1','tigers-2','lions-8',1,now())`, [id]);
  server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  url = 'ws://127.0.0.1:' + server.address().port + '/ws';
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  hub = attachHub(server);
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const socket of hub.clients) socket.terminate();
  await new Promise(resolve => hub.close(resolve));
  vi.useRealTimers();
  await new Promise(resolve => server.close(resolve));
  // The isolated schema (including all match fixtures) is dropped by testSchema.
});

async function connect(since = 0, options) {
  const socket = new WebSocket(url + '?matchId=' + id + '&since=' + since, options);
  const received = [];
  socket.on('message', data => received.push(JSON.parse(data)));
  const closed = once(socket, 'close');
  await once(socket, 'open');
  return {
    socket, received, closed,
    seqs: () => received.filter(m => m.type === 'ball').map(m => m.seq),
    wait: n => vi.waitFor(() => expect(received.length).toBeGreaterThanOrEqual(n),
      { interval: 10, timeout: 2000 }),
  };
}

const range = n => Array.from({ length: n }, (_, i) => i + 1);

it('fans out the exact ball to two live clients within one second', async () => {
  const clients = await Promise.all([connect(), connect()]);
  await tick(id);
  await Promise.all(clients.map(c => c.wait(1)));
  const start = performance.now();
  const { ball, scoreboard } = await tick(id);
  await Promise.all(clients.map(c => c.wait(2)));
  expect(performance.now() - start).toBeLessThan(1000);
  expect(clients[0].received).toEqual(clients[1].received);
  expect(clients[0].received[0]).toMatchObject({ batter: 'Arin Vale', bowler: 'Rune Frost' });
  expect(clients[0].received[1]).toEqual({
    type: 'ball', seq: 2, cycle: 1, innings: 1, over_no: 1, ball_in_over: ball.ball_in_over,
    batter: expect.any(String), bowler: 'Rune Frost', batter_runs: ball.batter_runs,
    extra_type: ball.extra_type, extra_runs: ball.extra_runs, is_wicket: ball.is_wicket,
    legal: ball.legal, scoreboard,
  });
});

it('reconnects after five missed deliveries and continues live exactly once', async () => {
  const first = await connect();
  await tick(id);
  await first.wait(1);
  first.socket.close();
  await first.closed;
  for (let i = 0; i < 5; i++) await tick(id);
  const next = await connect(first.received[0].seq);
  await next.wait(5);
  await tick(id);
  await next.wait(6);
  expect(next.seqs()).toEqual([2, 3, 4, 5, 6, 7]);
});

it('buffers commits on both sides of the replay snapshot and deduplicates overlap', async () => {
  await tick(id);
  const query = pool.query.bind(pool);
  vi.spyOn(pool, 'query').mockImplementation(async (sql, args) => {
    if (!sql.includes('ORDER BY b.seq LIMIT 1000')) return query(sql, args);
    await tick(id);
    const page = await query(sql, args);
    await tick(id);
    return page;
  });
  const client = await connect();
  await client.wait(3);
  await tick(id);
  await client.wait(4);
  expect(client.seqs()).toEqual([1, 2, 3, 4]);
});

it('never publishes a delivery when COMMIT fails', async () => {
  const client = await connect();
  await tick(id);
  await client.wait(1);
  const connection = await pool.connect();
  const query = connection.query.bind(connection);
  vi.spyOn(pool, 'connect').mockResolvedValueOnce(connection);
  vi.spyOn(connection, 'query').mockImplementation((sql, args) => {
    if (sql === 'COMMIT') throw new Error('commit failed');
    return query(sql, args);
  });
  await expect(tick(id)).rejects.toThrow('commit failed');
  vi.restoreAllMocks();
  const over = messages.overScored(1, 1, 1, 14, '11+');
  const rows = [{ name: 'Fan', points: 10 }];
  broadcast(id, over);
  broadcast(id, messages.leaderboard(1, rows));
  await client.wait(3);
  expect(client.received.slice(1)).toEqual([
    { type: 'over_scored', cycle: 1, innings: 1, over_no: 1, runs: 14, bucket: '11+' },
    { type: 'leaderboard', cycle: 1, rows },
  ]);
});

it('reports a hole in stored history before sending any later ball', async () => {
  await pool.query('UPDATE matches SET next_seq=2 WHERE id=$1', [id]);
  await tick(id);
  const client = await connect();
  expect((await client.closed)[0]).toBe(1011);
  expect(client.received).toEqual([{ type: 'error', code: 'replay_gap' }]);
});

it('keeps the simulator loop and concurrent admin requests in database order', async () => {
  const api = request(server);
  const { body } = await api.post('/api/auth/login').send({
    email: process.env.SEED_ADMIN_EMAIL, password: process.env.SEED_ADMIN_PASSWORD,
  }).expect(200);
  const client = await connect();
  const stop = startSimulator(id, 2);
  try {
    await client.wait(1);
    await Promise.all(range(12).map(() => api.post('/api/matches/' + id + '/simulate')
      .set('Authorization', 'Bearer ' + body.token).expect(200)));
    await client.wait(14);
  } finally {
    await stop();
  }
  const { rows } = await pool.query('SELECT seq FROM balls WHERE match_id=$1 ORDER BY seq', [id]);
  await client.wait(rows.length);
  expect(client.seqs()).toEqual(range(rows.length));
});

it('holds a later commit and its match_end until the preceding ball is delivered', async () => {
  const client = await connect();
  await tick(id);
  await client.wait(1);
  const first = client.received[0];
  broadcast(id, { ...first, seq: 3 });
  const end = messages.matchEnd(1, { winner: null, result: 'tie' });
  broadcast(id, end, 3);
  broadcast(id, { ...first, seq: 2 });
  broadcast(id, { ...first, seq: 3 });
  broadcast(id, messages.commentary(3, 'Tie', 'template'));
  await client.wait(5);
  expect(client.seqs()).toEqual([1, 2, 3]);
  expect(client.received.slice(3)).toEqual([end,
    { type: 'commentary', seq: 3, text: 'Tie', source: 'template' }]);
});

it('sends match_end after the final ball and replays the historical chase scoreboard', async () => {
  await pool.query('UPDATE matches SET runs=150,legal_balls=119,over_no=20,ball_in_over=5 WHERE id=$1', [id]);
  let last;
  do { last = await tick(id); } while (!last.ball.legal);
  const client = await connect();
  await client.wait(last.ball.seq);
  await pool.query('UPDATE matches SET legal_balls=119,over_no=20,ball_in_over=5 WHERE id=$1', [id]);
  let final;
  do { final = await tick(id); } while (!final.result);
  await client.wait(final.ball.seq + 1);
  expect(client.received.at(-1)).toEqual({ type: 'match_end', cycle: 1, ...final.result });
  expect(client.received.at(-2).scoreboard).toEqual(final.scoreboard);
  await pool.query("UPDATE matches SET updated_at=now()-interval '21 seconds' WHERE id=$1", [id]);
  await tick(id);
  const history = await connect();
  await history.wait(final.ball.seq + 1);
  expect(history.received.slice(0, final.ball.seq)).toEqual(client.received.slice(0, final.ball.seq));
});

it('truncates only above 1000 and never jumps past missing rows', async () => {
  await pool.query(`
    INSERT INTO balls (match_id,cycle,seq,innings,over_no,ball_in_over,batter_id,bowler_id,
      batter_runs,extra_runs,is_wicket,legal,score_after,wickets_after,overs_after)
    SELECT $1,1,n,1,1,1,'tigers-1','lions-8',0,0,false,true,0,0,'0.1'
    FROM generate_series(1,1001) n`, [id]);
  await pool.query('UPDATE matches SET next_seq=1002 WHERE id=$1', [id]);
  const behind = await connect();
  await behind.closed;
  expect(behind.seqs()).toEqual(range(1000));
  expect(behind.received.at(-1)).toEqual({ type: 'replay_truncated', next_since: 1000 });
  const exact = await connect(1);
  await exact.wait(1000);
  await tick(id);
  await exact.wait(1001);
  expect(exact.seqs()).toEqual(range(1002).slice(1));
});

it.each(['matchId=unknown&since=0', 'since=0', 'matchId=ID&since=1.5', 'matchId=ID&since=bad',
  'matchId=ID&since=-1', 'matchId=ID&since=0&since=1', 'matchId=ID'])('closes 1008 for %s', async query => {
  const socket = new WebSocket(url + '?' + query.replace('ID', id));
  expect((await once(socket, 'close'))[0]).toBe(1008);
});

it('pings at 15 seconds and removes only the unresponsive socket at the next interval', async () => {
  const dead = await connect(0, { autoPong: false });
  const live = await connect();
  await tick(id);
  await Promise.all([dead.wait(1), live.wait(1)]);
  const ping = once(dead.socket, 'ping');
  const pong = once([...hub.clients][1], 'pong');
  vi.advanceTimersByTime(15000);
  await Promise.all([ping, pong]);
  expect(hub.clients.size).toBe(2);
  vi.advanceTimersByTime(15000);
  await dead.closed;
  await vi.waitFor(() => expect(hub.clients.size).toBe(1));
  const chat = messages.chat('55', 'Fan', 'Hi', new Date().toISOString());
  expect(broadcast('another-match', chat)).toBe(0);
  expect(broadcast(id, chat)).toBe(1);
  await live.wait(2);
  expect(live.received[1]).toEqual({ type: 'chat', id: 55, user: 'Fan', text: 'Hi', created_at: chat.created_at });
});

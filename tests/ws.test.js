import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import request from 'supertest';
import WebSocket from 'ws';
import './testSchema.js';
import { createApp } from '../server/app.js';
import * as ai from '../server/ai.js';
import { recoverCommentary } from '../server/commentary.js';
import { pool, transaction } from '../server/db.js';
import { attachHub, broadcast, hasClients, messages } from '../server/hub.js';
import { scoreOver } from '../server/predictions.js';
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
  const commentary = [];
  socket.on('message', data => {
    const event = JSON.parse(data);
    if (event.type === 'commentary') commentary.push(event);
    else received.push(event);
  });
  const closed = once(socket, 'close');
  await once(socket, 'open');
  return {
    socket, received, commentary, closed,
    seqs: () => received.filter(m => m.type === 'ball').map(m => m.seq),
    wait: n => vi.waitFor(() => expect(received.length).toBeGreaterThanOrEqual(n),
      { interval: 10, timeout: 2000 }),
  };
}

const range = n => Array.from({ length: n }, (_, i) => i + 1);

async function signup(name) {
  const { body } = await request(server).post('/api/auth/signup').send({
    email: randomUUID() + '@example.test', password: 'Test1' + randomUUID(), name,
  }).expect(201);
  return 'Bearer ' + body.token;
}

it('persists one line per ball before broadcasting, including recovery of unfinished rows', async () => {
  await tick(id);
  await vi.waitFor(async () => {
    const page = await request(server).get('/api/matches/' + id + '/balls').expect(200);
    expect(page.body.balls[0]).toMatchObject({
      commentary: expect.any(String), commentary_source: 'template', commentary_model: null,
    });
  });
  await pool.query('UPDATE balls SET commentary=NULL, commentary_source=NULL WHERE match_id=$1', [id]);
  const client = await connect();
  await client.wait(1);
  expect(hasClients(id)).toBe(true);
  await recoverCommentary();
  await tick(id);
  await vi.waitFor(() => expect(client.commentary).toHaveLength(2));
  const page = await request(server).get('/api/matches/' + id + '/balls').expect(200);
  expect(client.commentary).toEqual(page.body.balls.map(b => messages.commentary(b.seq, b.commentary, 'template')));
  await recoverCommentary();
  expect(client.commentary).toHaveLength(2);
});

it('sends the ball while the model is pending and publishes its stored line exactly once', async () => {
  const client = await connect();
  await vi.waitFor(() => expect(hasClients(id)).toBe(true));
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const generate = vi.spyOn(ai, 'generate').mockReturnValue(pending);
  await tick(id);
  await client.wait(1);
  expect(client.commentary).toEqual([]);
  expect(generate).toHaveBeenCalledTimes(1);
  const fact = generate.mock.calls[0][2];
  finish({ text: fact, model: 'gemma-4-26b-a4b-it' });
  await vi.waitFor(() => expect(client.commentary).toEqual([messages.commentary(1, fact, 'llm')]));
  const page = await request(server).get('/api/matches/' + id + '/balls').expect(200);
  expect(page.body.balls[0]).toMatchObject({
    commentary: fact, commentary_source: 'llm', commentary_model: 'gemma-4-26b-a4b-it',
  });
});

it.each([
  ['ordinary over', 1, 5, null, false],
  ['first innings', 1, 119, null, true],
  ['match mid-over', 2, 2, 2, true],
])('routes a two that ends the %s', async (_, innings, legal, target, eligible) => {
  // The first delivery of cycle 55 is a two, ineligible on its own.
  await pool.query(`
    UPDATE matches SET cycle=55, innings=$2, legal_balls=$3, over_no=$3/6+1,
      ball_in_over=$3%6, target=$4 WHERE id=$1`, [id, innings, legal, target]);
  const client = await connect();
  await vi.waitFor(() => expect(hasClients(id)).toBe(true));
  const generate = vi.spyOn(ai, 'generate').mockImplementation(async (_, __, fact, options) =>
    options.route === 'flash' ? { text: fact, model: 'gemini-3.5-flash-lite' } : null);
  const { ball } = await tick(id);
  expect(ball.batter_runs).toBe(2);
  await vi.waitFor(() => expect(client.commentary).toHaveLength(1));
  expect(generate.mock.calls.map(call => call[3].route)).toEqual(
    eligible ? ['primary', 'backup', 'flash'] : ['primary', 'backup']);
  const { rows } = await pool.query(
    'SELECT commentary_source, commentary_model FROM balls WHERE match_id=$1', [id]);
  expect(rows).toEqual([eligible
    ? { commentary_source: 'llm', commentary_model: 'gemini-3.5-flash-lite' }
    : { commentary_source: 'template', commentary_model: null }]);
});

it('scores a 14-run over once and publishes the same leaderboard as REST', async () => {
  // Cycle 55 opens with 2, 6, 3, 0, 2, a wide and a wicket.
  await pool.query('UPDATE matches SET cycle=55 WHERE id=$1', [id]);
  const path = '/api/matches/' + id;
  const rows = [{ name: 'Zoe', points: 10 }, { name: 'Ali', points: 3 }, { name: 'Dev', points: 0 }];
  const buckets = ['11+', '6-10', '0-5'];
  for (const [i, { name }] of rows.entries()) {
    const token = await signup(name);
    await request(server).post(path + '/predictions').set('Authorization', token)
      .send({ innings: 1, over: 1, bucket: buckets[i] }).expect(201);
  }

  const client = await connect();
  await tick(id);
  await client.wait(1);
  for (let i = 2; i <= 6; i++) await tick(id);
  const predictions = async () => (await pool.query(`
    SELECT bucket, status, actual_runs, points, scored_at FROM predictions
    WHERE match_id=$1 ORDER BY points DESC`, [id])).rows;
  expect((await predictions()).map(p => p.status)).toEqual(['locked', 'locked', 'locked']);
  const { ball } = await tick(id);
  await client.wait(9);
  expect(client.seqs()).toEqual(range(7));
  expect(client.received.slice(7)).toEqual([
    { type: 'over_scored', cycle: 55, innings: 1, over_no: 1, runs: 14, bucket: '11+' },
    { type: 'leaderboard', cycle: 55, rows },
  ]);
  const scored = await predictions();
  expect(scored).toEqual(rows.map(({ points }, i) => ({
    bucket: buckets[i], status: 'scored', actual_runs: 14, points, scored_at: expect.any(Date),
  })));
  await transaction(db => scoreOver(db, ball, false));
  expect(await predictions()).toEqual(scored);
  await request(server).get(path + '/leaderboard').expect(200, { leaderboard: rows });
});

it('rejects whole-word abuse and only stores and broadcasts the harmless message', async () => {
  const token = await signup('Fan');
  const client = await connect();
  await tick(id);
  await client.wait(1);
  const chat = text => request(server).post('/api/matches/' + id + '/chat')
    .set('Authorization', token).send({ text });
  for (const text of ['You ASS!', 'ChUtIyA!', 'मादरचोद।', 'behen chod']) await chat(text).expect(422);
  const text = 'Classy shot, fantastic pass!';
  const { body: { message } } = await chat(text).expect(201);
  await client.wait(2);
  expect(client.received.slice(1)).toEqual([
    { type: 'chat', id: Number(message.id), user: 'Fan', text, created_at: message.created_at },
  ]);
  const { rows } = await pool.query('SELECT text FROM chat_messages WHERE match_id=$1', [id]);
  expect(rows).toEqual([{ text }]);
});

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

it('rolls back scoring and publishes no ball or scoring events when COMMIT fails', async () => {
  const token = await signup('Fan');
  await request(server).post('/api/matches/' + id + '/predictions').set('Authorization', token)
    .send({ innings: 1, over: 1, bucket: '6-10' }).expect(201);
  const client = await connect();
  for (let i = 0; i < 5; i++) await tick(id);
  await client.wait(5);
  const connection = await pool.connect();
  const query = connection.query.bind(connection);
  vi.spyOn(pool, 'connect').mockResolvedValueOnce(connection);
  vi.spyOn(connection, 'query').mockImplementation((sql, args) => {
    if (sql === 'COMMIT') throw new Error('commit failed');
    return query(sql, args);
  });
  await expect(tick(id)).rejects.toThrow('commit failed');
  vi.restoreAllMocks();
  const { rows } = await pool.query('SELECT status, points FROM predictions WHERE match_id=$1', [id]);
  expect(rows).toEqual([{ status: 'locked', points: null }]);
  const marker = messages.chat(1, 'Fan', 'Still five balls', new Date().toISOString());
  broadcast(id, marker);
  await client.wait(6);
  expect(client.received.slice(5)).toEqual([marker]);
  await vi.waitFor(() => expect(client.commentary).toHaveLength(5));
  expect(client.commentary.every(m => m.seq <= 5)).toBe(true);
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
    await vi.waitFor(() => expect(client.seqs().length).toBeGreaterThanOrEqual(14));
  } finally {
    await stop();
  }
  const { rows } = await pool.query('SELECT seq FROM balls WHERE match_id=$1 ORDER BY seq', [id]);
  await vi.waitFor(() => expect(client.seqs()).toHaveLength(rows.length));
  expect(client.seqs()).toEqual(range(rows.length));
});

it('holds a later commit and all its events until the preceding ball is delivered', async () => {
  const client = await connect();
  await tick(id);
  await client.wait(1);
  const first = client.received[0];
  broadcast(id, { ...first, seq: 3 });
  const over = messages.overScored(1, 1, 1, 14, '11+');
  const board = messages.leaderboard(1, []);
  const end = messages.matchEnd(1, { winner: null, result: 'tie' });
  broadcast(id, over, 3);
  broadcast(id, board, 3);
  broadcast(id, end, 3);
  broadcast(id, { ...first, seq: 2 });
  broadcast(id, { ...first, seq: 3 });
  broadcast(id, messages.commentary(3, 'Tie', 'template'));
  await client.wait(6);
  expect(client.seqs()).toEqual([1, 2, 3]);
  expect(client.received.slice(3)).toEqual([over, board, end]);
  await vi.waitFor(() => expect(client.commentary).toContainEqual(
    { type: 'commentary', seq: 3, text: 'Tie', source: 'template' }));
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
  await client.wait(final.ball.seq + 3);
  expect(client.received.at(-4).scoreboard).toEqual(final.scoreboard);
  expect(client.received.at(-3)).toMatchObject({ type: 'over_scored', innings: 2, over_no: 20 });
  expect(client.received.at(-2)).toEqual({ type: 'leaderboard', cycle: 1, rows: [] });
  expect(client.received.at(-1)).toEqual({ type: 'match_end', cycle: 1, ...final.result });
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

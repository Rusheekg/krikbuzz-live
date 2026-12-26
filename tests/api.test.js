import { randomUUID } from 'node:crypto';
import { beforeAll, beforeEach, expect, it } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import './testSchema.js';
import { pool } from '../server/db.js';
import { createApp } from '../server/app.js';
import { nextDelivery } from '../server/sim.js';
import { REFUSAL } from '../server/ask.js';

let api, fan, admin, id, path;
const signup = { name: 'Test', email: 'signup@example.test', password: 'Test1' + randomUUID() };
const pick = { innings: 1, over: 1, bucket: '0-5' };
const chat = { text: 'Hello' };
const ask = { question: 'What happened?' };

beforeAll(async () => {
  const client = request(createApp());
  async function login(role) {
    const prefix = 'SEED_' + role.toUpperCase();
    const { body } = await client.post('/api/auth/login').send({
      email: process.env[prefix + '_EMAIL'], password: process.env[prefix + '_PASSWORD'],
    }).expect(200);
    expect(body.user.role).toBe(role);
    expect(body.user).not.toHaveProperty('password_hash');
    return 'Bearer ' + body.token;
  }
  fan = await login('fan');
  admin = await login('admin');
});

beforeEach(async () => {
  api = request(createApp());
  id = randomUUID();
  path = '/api/matches/' + id;
  await pool.query(`
    INSERT INTO matches (id, status, cycle, batting_team_id, bowling_team_id, innings,
      over_no, ball_in_over, runs, wickets, legal_balls, striker_id, non_striker_id,
      bowler_id, next_seq, updated_at)
    VALUES ($1,'live',1,'tigers','lions',1,1,0,0,0,0,'tigers-1','tigers-2','lions-8',1,now())`, [id]);
});

function post(route, data, token = fan) {
  return api.post(path + '/' + route).set('Authorization', token).send(data);
}

it('enforces startup secret, Helmet, CORS, JSON parsing and body limits', async () => {
  const { JWT_SECRET, CORS_ORIGIN } = process.env;
  try {
    delete process.env.JWT_SECRET;
    expect(() => createApp()).toThrow(/JWT_SECRET/);
    process.env.JWT_SECRET = 'change-me';
    expect(() => createApp()).toThrow(/JWT_SECRET/);
    process.env.JWT_SECRET = JWT_SECRET;
    process.env.CORS_ORIGIN = 'https://a.test, https://b.test';
    const client = request(createApp());
    await client.get('/api/health').set('Origin', 'https://b.test')
      .expect('Access-Control-Allow-Origin', 'https://b.test').expect('X-Content-Type-Options', 'nosniff');
    const denied = await client.get('/api/health').set('Origin', 'https://other.test');
    expect(denied.headers).not.toHaveProperty('access-control-allow-origin');
  } finally {
    process.env.JWT_SECRET = JWT_SECRET;
    if (CORS_ORIGIN === undefined) delete process.env.CORS_ORIGIN;
    else process.env.CORS_ORIGIN = CORS_ORIGIN;
  }
  await api.post('/api/auth/login').type('json').send('{').expect(400);
  await api.post('/api/auth/signup').send({ ...signup, name: 'a'.repeat(10240) }).expect(413);
});

it('forces fan signup, hashes passwords, issues expiring JWTs and rejects duplicates', async () => {
  const { body } = await api.post('/api/auth/signup').send({ ...signup, role: 'admin' }).expect(201);
  expect(body.user).toEqual({ id: expect.any(String), email: signup.email, name: signup.name, role: 'fan' });
  const claims = jwt.verify(body.token, process.env.JWT_SECRET);
  expect(claims.sub).toBe(body.user.id);
  expect(claims.exp).toBeGreaterThan(claims.iat);
  const { rows: [row] } = await pool.query('SELECT password_hash FROM users WHERE id=$1', [claims.sub]);
  expect(bcrypt.getRounds(row.password_hash)).toBe(10);
  await api.post('/api/auth/signup').send(signup).expect(409);
  const credentials = { email: signup.email, password: signup.password };
  const login = await api.post('/api/auth/login').send(credentials).expect(200);
  expect(login.body.user).toEqual(body.user);
  await api.post('/api/auth/login').send({ ...credentials, password: 'Mistake123' }).expect(401);
});

it('limits signup to 20 a minute per IP', async () => {
  for (let i = 0; i < 20; i++) await api.post('/api/auth/signup').send({ ...signup, email: 'bad' }).expect(400);
  await api.post('/api/auth/signup').send({ ...signup, email: 'bad' }).expect(429);
});

it('rejects malformed signup and login data and limits login by IP', async () => {
  for (const invalid of [{ email: 'bad' }, { password: 'Ab1' }, { password: 'abcdefgh' },
    { password: '12345678' }, { name: ' ' }]) {
    const res = await api.post('/api/auth/signup').send({ ...signup, ...invalid }).expect(400);
    expect(res.body).toEqual({ error: expect.any(String) });
  }
  const login = () => api.post('/api/auth/login').send({ email: 'bad', password: signup.password });
  for (let i = 0; i < 10; i++) await login().expect(400);
  await login().expect(429);
});

it('requires authentication and restricts simulation to admins', async () => {
  for (const route of ['predictions', 'chat', 'simulate']) {
    await api.post(path + '/' + route).expect(401);
  }
  await post('chat', chat, 'Bearer invalid').expect(401);
  const expired = jwt.sign({ sub: randomUUID(), role: 'admin' }, process.env.JWT_SECRET, { expiresIn: -1 });
  await post('simulate', {}, 'Bearer ' + expired).expect(401);
  await post('simulate').expect(403);
});

it('returns 404 for every route on an unknown match', async () => {
  path = '/api/matches/unknown';
  for (const route of ['balls', 'leaderboard', 'state']) await api.get(path + '/' + route).expect(404);
  await post('predictions', pick).expect(404);
  await post('chat', chat).expect(404);
  await api.post(path + '/ask').send(ask).expect(404);
  await post('simulate', {}, admin).expect(404);
});

it('returns 400 for an invalid prediction bucket', async () => {
  for (const bucket of ['invalid', '0-6', '11', '', 5, null]) {
    const res = await post('predictions', { ...pick, bucket }).expect(400);
    expect(res.body).toEqual({ error: expect.any(String) });
  }
});

it('lists matches, simulates through tick, pages balls and rejects intermission', async () => {
  const list = await api.get('/api/matches').expect(200);
  expect(list.body.matches.some(m => m.id === id)).toBe(true);
  for (const seq of [1, 2]) {
    const { body } = await post('simulate', undefined, admin).expect(200);
    expect(body).toEqual({ status: 'generated', ball: expect.objectContaining({ match_id: id, seq }) });
  }
  const balls = path + '/balls';
  const page = await api.get(balls + '?limit=1').expect(200);
  expect(page.body).toEqual({ balls: [expect.objectContaining({ seq: 1 })], next_since: 1 });
  const second = await api.get(balls + '?since=1&limit=500').expect(200);
  expect(second.body).toEqual({ balls: [expect.objectContaining({ seq: 2 })], next_since: 2 });
  await api.get(balls + '?since=2').expect(200, { balls: [], next_since: 2 });
  for (const query of ['limit=501', 'limit=0', 'since=-1', 'since=1.2', 'since=1&since=2']) {
    await api.get(balls + '?' + query).expect(400);
  }
  await pool.query("UPDATE matches SET status='intermission' WHERE id=$1", [id]);
  await post('simulate', {}, admin).expect(409, { error: 'intermission' });
});

async function selectDelivery(predicate) {
  const { rows: [match] } = await pool.query('SELECT cycle, next_seq FROM matches WHERE id=$1', [id]);
  for (let seq = Number(match.next_seq); seq <= 1000; seq++) {
    if (predicate(nextDelivery({ cycle: match.cycle, next_seq: seq }))) {
      await pool.query('UPDATE matches SET next_seq=$2 WHERE id=$1', [id, seq]);
      return;
    }
  }
  throw new Error('No matching delivery');
}

it('accepts exactly one of two concurrent predictions for the same user and over', async () => {
  const responses = await Promise.all([post('predictions', pick), post('predictions', pick)]);
  expect(responses.map(r => r.status).sort()).toEqual([201, 409]);
  expect(responses.find(r => r.status === 201).body.prediction).toMatchObject({ status: 'open', cycle: 1 });
  expect((await pool.query('SELECT id FROM predictions WHERE match_id=$1', [id])).rowCount).toBe(1);
});

it.each(['wide', 'noball', null])('serializes a prediction racing the first delivery (%s)', async extra => {
  await selectDelivery(d => d.extra_type === extra);
  await post('predictions', { ...pick, bucket: 'invalid' }).expect(400);
  await post('predictions', { ...pick, over: 2 }).expect(409);
  await post('predictions', pick).expect(201);
  const [, racing] = await Promise.all([
    post('simulate', {}, admin).expect(200), post('predictions', pick, admin),
  ]);
  expect([201, 409]).toContain(racing.status);
  await post('predictions', pick, admin).expect(409);
  const locked = await pool.query('SELECT status FROM predictions WHERE match_id=$1', [id]);
  expect(locked.rows).toEqual(Array(racing.status === 201 ? 2 : 1).fill({ status: 'locked' }));
  await post('predictions', { ...pick, over: 2 }, admin).expect(201);
});

it('scores the partial over on the last wicket and gives zero for the unplayed over', async () => {
  await pool.query('UPDATE matches SET wickets=9 WHERE id=$1', [id]);
  await post('predictions', pick).expect(201);
  await selectDelivery(d => d.batter_runs === 4);
  await post('simulate', {}, admin).expect(200);
  await post('predictions', { ...pick, over: 2 }).expect(201);
  await selectDelivery(d => d.is_wicket);
  await post('simulate', {}, admin).expect(200);
  const { rows } = await pool.query(`
    SELECT over_no, status, actual_runs, points, scored_at FROM predictions
    WHERE match_id=$1 ORDER BY over_no`, [id]);
  expect(rows).toEqual([
    { over_no: 1, status: 'scored', actual_runs: 4, points: 10, scored_at: expect.any(Date) },
    { over_no: 2, status: 'scored', actual_runs: null, points: 0, scored_at: expect.any(Date) },
  ]);
  await post('predictions', { ...pick, innings: 2 }).expect(201);
});

it('locks and scores a chase that ends on its opening wide', async () => {
  await pool.query('UPDATE matches SET innings=2, target=1 WHERE id=$1', [id]);
  await selectDelivery(d => d.extra_type === 'wide');
  await post('predictions', { ...pick, innings: 2 }).expect(201);
  await post('simulate', {}, admin).expect(200);
  const { rows } = await pool.query(
    'SELECT status, actual_runs, points FROM predictions WHERE match_id=$1', [id]);
  expect(rows).toEqual([{ status: 'scored', actual_runs: 1, points: 10 }]);
});

it('sums current cycle points and sorts ties by name', async () => {
  await post('predictions', pick).expect(201);
  await post('predictions', pick, admin).expect(201);
  await pool.query("UPDATE predictions SET points=3, status='scored' WHERE match_id=$1", [id]);
  const url = path + '/leaderboard';
  await api.get(url).expect(200, { leaderboard: [{ name: 'Demo Admin', points: 3 }, { name: 'Demo Fan', points: 3 }] });
  await pool.query(`INSERT INTO predictions (match_id,cycle,user_id,innings,over_no,points,status)
    SELECT $1,1,id,1,2,10,'scored' FROM users WHERE role='fan' AND name='Demo Fan'`, [id]);
  await api.get(url).expect(200, { leaderboard: [{ name: 'Demo Fan', points: 13 }, { name: 'Demo Admin', points: 3 }] });
  await pool.query('UPDATE matches SET cycle=2 WHERE id=$1', [id]);
  await api.get(url).expect(200, { leaderboard: [] });
});

it('validates and moderates chat and throttles the sixth message per user and match', async () => {
  await post('chat', { text: ' ' }).expect(400);
  await post('chat', { text: 'bad\0text' }).expect(400);
  await request(createApp({ isAbusive: () => true })).post(path + '/chat')
    .set('Authorization', fan).send(chat).expect(422);
  for (let i = 0; i < 5; i++) {
    const { body } = await post('chat', chat).expect(201);
    expect(body.message).toMatchObject({ match_id: id, ...chat });
  }
  await post('chat', chat).expect(429);
  await post('chat', chat, admin).expect(201);
  expect((await pool.query('SELECT id FROM chat_messages WHERE match_id=$1', [id])).rowCount).toBe(6);
});

it('validates Ask and limits public refusals to ten per IP', async () => {
  const url = path + '/ask';
  await request(createApp()).post(url).send({ question: '' }).expect(400);
  for (let i = 0; i < 10; i++) {
    const { body } = await api.post(url).send(ask).expect(200);
    expect(body).toEqual({ answer: REFUSAL, grounded: false });
  }
  await api.post(url).send(ask).expect(429);
});

it('adds a machine-readable code beside the error on 409 predictions', async () => {
  await post('predictions', pick).expect(201);
  await post('predictions', pick).expect(409, { error: 'Duplicate prediction', code: 'duplicate' });
  await post('predictions', { ...pick, over: 5 }).expect(409, { error: 'Prediction locked', code: 'locked' });
});

it('reports the current target over and moves it once the over starts', async () => {
  const url = path + '/prediction-target';
  await api.get(url).expect(200, { target: { cycle: 1, innings: 1, over: 1 } });
  await post('simulate', {}, admin).expect(200);
  await api.get(url).expect(200, { target: { cycle: 1, innings: 1, over: 2 } });
  await pool.query("UPDATE matches SET status='intermission' WHERE id=$1", [id]);
  await api.get(url).expect(200, { target: null });
  await api.get('/api/matches/unknown/prediction-target').expect(404);
});

it('lists only my predictions for the current cycle', async () => {
  const url = path + '/predictions';
  await api.get(url).expect(401);
  await api.get('/api/matches/unknown/predictions').set('Authorization', fan).expect(404);
  await api.get(url).set('Authorization', fan).expect(200, { predictions: [] });
  await post('predictions', pick).expect(201);
  await post('predictions', pick, admin).expect(201);
  const { body } = await api.get(url).set('Authorization', fan).expect(200);
  expect(body.predictions).toEqual([{
    id: expect.any(String), cycle: 1, innings: 1, over_no: 1, bucket: '0-5', status: 'open',
    actual_runs: null, points: null, scored_at: null, created_at: expect.any(String),
  }]);
  await pool.query('UPDATE matches SET cycle=2 WHERE id=$1', [id]);
  await api.get(url).set('Authorization', fan).expect(200, { predictions: [] });
});

it('reports current batters, bowler and innings scores as a read-only snapshot', async () => {
  const url = path + '/state';
  await api.get('/api/matches/unknown/state').expect(404);
  await api.get(url + '?since=1').expect(400);
  await api.get(url).expect(200, { state: {
    status: 'live', cycle: 1, innings: 1, latest_seq: 0,
    batters: [
      { name: 'Arin Vale', runs: 0, balls: 0, on_strike: true },
      { name: 'Niko Thorne', runs: 0, balls: 0, on_strike: false },
    ],
    bowler: { name: 'Rune Frost', overs: '0.0', runs: 0, wickets: 0 },
    innings_scores: [{ innings: 1, team_id: 'tigers', runs: 0, wickets: 0, overs: '0.0' }],
  } });

  await pool.query(`
    UPDATE matches SET cycle=2, innings=2, batting_team_id='lions', bowling_team_id='tigers',
      runs=7, wickets=1, legal_balls=4, target=12, over_no=1, ball_in_over=4,
      striker_id='lions-1', non_striker_id='lions-3', bowler_id='tigers-8', next_seq=9 WHERE id=$1;`, [id]);
  await pool.query(`
    INSERT INTO balls (match_id, cycle, seq, innings, over_no, ball_in_over, batter_id, bowler_id,
      batting_team_id, batter_runs, extra_type, extra_runs, is_wicket, legal,
      score_after, wickets_after, overs_after, created_at)
    SELECT $1, cycle, seq, innings, 1, 0, batter, bowler, team, runs, extra, extra_runs, wicket, legal,
      score, wkts, overs, now()
    FROM (VALUES
      (2,1,1,'tigers-1','lions-8','tigers',6,NULL,0,false,true,6,0,'0.1'),
      (2,2,1,'tigers-1','lions-8','tigers',5,NULL,0,false,true,11,0,'0.2'),
      (2,3,1,'tigers-2','lions-8','tigers',0,NULL,0,true,true,11,1,'0.3'),
      (2,4,2,'lions-1','tigers-8','lions',4,NULL,0,false,true,4,0,'0.1'),
      (2,5,2,'lions-1','tigers-8','lions',0,'wide',1,false,false,5,0,'0.1'),
      (2,6,2,'lions-2','tigers-8','lions',0,NULL,0,true,true,5,1,'0.2'),
      (2,7,2,'lions-1','tigers-8','lions',2,NULL,0,false,true,7,1,'0.3'),
      (2,8,2,'lions-3','tigers-9','lions',0,NULL,0,false,true,7,1,'0.4'),
      (1,100,2,'lions-1','tigers-8','lions',6,NULL,0,true,true,6,1,'0.1')
    ) AS v(cycle, seq, innings, batter, bowler, team, runs, extra, extra_runs, wicket, legal, score, wkts, overs)`,
  [id]);
  const scores = [
    { innings: 1, team_id: 'tigers', runs: 11, wickets: 1, overs: '0.3' },
    { innings: 2, team_id: 'lions', runs: 7, wickets: 1, overs: '0.4' },
  ];
  // Wides are not balls faced; other cycles and other bowlers never leak in.
  await api.get(url).expect(200, { state: {
    status: 'live', cycle: 2, innings: 2, latest_seq: 8,
    batters: [
      { name: 'Zev Alder', runs: 6, balls: 2, on_strike: true },
      { name: 'Soren Pike', runs: 0, balls: 1, on_strike: false },
    ],
    bowler: { name: 'Kavi Brook', overs: '0.3', runs: 7, wickets: 1 },
    innings_scores: scores,
  } });
  await pool.query("UPDATE matches SET status='intermission' WHERE id=$1", [id]);
  await api.get(url).expect(200, { state: {
    status: 'intermission', cycle: 2, innings: 2, latest_seq: 8, batters: [], bowler: null, innings_scores: scores,
  } });
});

it('returns the last 50 chat messages oldest first with the sender name', async () => {
  const url = path + '/chat';
  await api.get(url).expect(200, { messages: [] });
  await api.get('/api/matches/unknown/chat').expect(404);
  await pool.query(`
    INSERT INTO chat_messages (match_id, user_id, text, created_at)
    SELECT $1, (SELECT id FROM users WHERE name='Demo Fan'), 'm' || n, now() FROM generate_series(1,55) n`, [id]);
  const { body } = await api.get(url).expect(200);
  expect(body.messages).toHaveLength(50);
  expect(body.messages[0]).toEqual({ id: expect.any(Number), user: 'Demo Fan', text: 'm6', created_at: expect.any(String) });
  expect(body.messages.at(-1).text).toBe('m55');
  expect(body.messages.map(m => m.id)).toEqual([...body.messages.map(m => m.id)].sort((a, b) => a - b));
});

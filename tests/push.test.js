import { randomUUID } from 'node:crypto';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import request from 'supertest';
import './testSchema.js';
import { pool } from '../server/db.js';
import { createApp } from '../server/app.js';
import { allowedEndpoint, notifyEvent, setSender } from '../server/push.js';

const good = 'https://fcm.googleapis.com/fcm/send/abc';
const body = endpoint => ({ endpoint, keys: { p256dh: 'p', auth: 'a' } });
let api, fan, fanId, sent;
const wicket = { ball: { is_wicket: true, batter: 'Arin Vale', batting_team_id: 'ta' }, scoreboard: { runs: 40, wickets: 3, overs: '5.2' }, result: null, inningsEnded: false };
const settle = () => new Promise(r => setTimeout(r, 50));

beforeAll(async () => {
  const login = await request(createApp()).post('/api/auth/login')
    .send({ email: process.env.SEED_FAN_EMAIL, password: process.env.SEED_FAN_PASSWORD }).expect(200);
  fan = 'Bearer ' + login.body.token;
  fanId = login.body.user.id;
});
beforeEach(async () => {
  api = request(createApp());
  sent = [];
  setSender(async (s, payload) => { sent.push({ endpoint: s.endpoint, payload: JSON.parse(payload) }); });
  await pool.query('DELETE FROM push_subscriptions');
  await pool.query("INSERT INTO teams (id, name) VALUES ('ta','Alpha XI'),('tb','Beta XI') ON CONFLICT DO NOTHING");
});
afterEach(() => vi.unstubAllEnvs());

function enable() {
  vi.stubEnv('VAPID_PUBLIC_KEY', 'pub');
  vi.stubEnv('VAPID_PRIVATE_KEY', 'priv');
  vi.stubEnv('VAPID_SUBJECT', 'mailto:a@example.test');
}
const subscribe = endpoint => api.post('/api/push/subscribe').set('Authorization', fan).send(body(endpoint));
const count = async () => (await pool.query('SELECT count(*)::int AS n FROM push_subscriptions')).rows[0].n;

it('accepts only https endpoints of known push services', () => {
  expect(allowedEndpoint(good)).toBe(true);
  expect(allowedEndpoint('https://updates.push.services.mozilla.com/wpush/v2/x')).toBe(true);
  expect(allowedEndpoint('https://web.push.apple.com/x')).toBe(true);
  expect(allowedEndpoint('https://wns2.notify.windows.com/x')).toBe(true);
  for (const bad of ['http://fcm.googleapis.com/x', 'https://evil.example/x', 'https://fcm.googleapis.com.evil.example/x',
    'https://localhost/x', 'https://fcm.googleapis.com:8443/x', 'not a url']) expect(allowedEndpoint(bad)).toBe(false);
});

it('accepts a real PushSubscription.toJSON() payload', async () => {
  enable();
  const real = { endpoint: good, expirationTime: null, keys: { p256dh: 'B' + 'x'.repeat(86), auth: 'y'.repeat(22) } };
  await api.post('/api/push/subscribe').set('Authorization', fan).send(real).expect(201);
  await api.post('/api/push/subscribe').set('Authorization', fan).send({ ...real, expirationTime: 1893456000000 }).expect(201);
  await api.post('/api/push/subscribe').set('Authorization', fan).send({ ...real, extra: 1 }).expect(400);
});

it('does nothing when VAPID keys are unset', async () => {
  expect((await api.get('/api/push/key').expect(200)).body.publicKey).toBeNull();
  await subscribe(good).expect(404);
  notifyEvent('demo', wicket);
  await settle();
  expect(sent).toHaveLength(0);
});

it('subscribes, validates, and unsubscribes', async () => {
  enable();
  expect((await api.get('/api/push/key')).body.publicKey).toBe('pub');
  await api.post('/api/push/subscribe').send(body(good)).expect(401);
  await subscribe('https://evil.example/x').expect(400);
  await subscribe('http://fcm.googleapis.com/x').expect(400);
  await subscribe(good).expect(201);
  await subscribe(good).expect(201); // same device again is one row
  expect(await count()).toBe(1);
  await api.post('/api/push/unsubscribe').send({ endpoint: good }).expect(401);
  await api.post('/api/push/unsubscribe').set('Authorization', fan).send({ endpoint: good }).expect(200);
  expect(await count()).toBe(0);
});

it('notifies on wickets and innings end only, at most once per user per 5 minutes', async () => {
  enable();
  await subscribe(good).expect(201);
  notifyEvent('demo', { ...wicket, ball: { is_wicket: false } });
  await settle();
  expect(sent).toHaveLength(0);
  notifyEvent('demo', wicket);
  await settle();
  expect(sent).toHaveLength(1);
  expect(sent[0].payload).toMatchObject({ title: 'Wicket', url: '/#/match/demo' });
  notifyEvent('demo', { ...wicket, inningsEnded: true });
  await settle();
  expect(sent).toHaveLength(1);
  await pool.query("UPDATE push_subscriptions SET last_sent_at = now() - interval '6 minutes'");
  notifyEvent('demo', { ...wicket, inningsEnded: true });
  await settle();
  expect(sent).toHaveLength(2);
  expect(sent[1].payload.title).toBe('Innings over');
});

it('deletes a subscription the push service reports gone, keeps one that merely failed', async () => {
  enable();
  await subscribe(good).expect(201);
  await subscribe('https://fcm.googleapis.com/fcm/send/other').expect(201);
  await pool.query("UPDATE push_subscriptions SET user_id=$1", [fanId]);
  setSender(async s => { throw Object.assign(new Error('x'), { statusCode: s.endpoint === good ? 410 : 500 }); });
  notifyEvent('demo', wicket);
  await settle();
  expect((await pool.query('SELECT endpoint FROM push_subscriptions')).rows.map(r => r.endpoint)).toEqual(['https://fcm.googleapis.com/fcm/send/other']);
});

it('never makes the caller wait for a slow push service', async () => {
  enable();
  await subscribe(good).expect(201);
  setSender(() => new Promise(() => {}));
  const started = Date.now();
  notifyEvent('demo', wicket);
  expect(Date.now() - started).toBeLessThan(50);
});

it('names the team in every message', async () => {
  enable();
  await subscribe(good).expect(201);
  const bodies = [];
  const fire = async event => {
    await pool.query("UPDATE push_subscriptions SET last_sent_at = NULL");
    notifyEvent('demo', event);
    await settle();
    bodies.push(sent.at(-1).payload.body);
  };
  const done = { ball: { is_wicket: false, batting_team_id: 'tb' }, scoreboard: { runs: 195, wickets: 6, overs: '19.3' }, inningsEnded: true };
  await fire(wicket);
  await fire({ ...wicket, inningsEnded: true });
  await fire({ ...done, result: { winner: 'tb', result: 'won by 4 wickets' } });
  await fire({ ...done, result: { winner: null, result: 'tie' } });
  expect(bodies).toEqual([
    'Arin Vale is out. Alpha XI 40/3 (5.2)',
    'Alpha XI 40/3 (5.2)',
    'Beta XI won by 4 wickets. Beta XI 195/6 (19.3).',
    'Match tied. Beta XI 195/6 (19.3).',
  ]);
});

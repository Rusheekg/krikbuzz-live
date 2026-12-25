import { once } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import request from 'supertest';
import WebSocket from 'ws';
import { createApp } from '../server/app.js';
import { attachHub } from '../server/hub.js';

afterEach(() => vi.unstubAllEnvs());

it.each([undefined, '1'])('ignores forged forwarding chains with hops %s', async hops => {
  vi.stubEnv('TRUST_PROXY_HOPS', hops);
  const app = createApp();
  const login = (n, ip) => request(app).post('/api/auth/login')
    .set('X-Real-IP', ip).set('X-Forwarded-For', '192.0.2.' + n).send({});
  for (let i = 1; i <= 10; i++) await login(i, '203.0.113.1').expect(400);
  await login(11, '203.0.113.1').expect(429);
  await login(12, '203.0.113.2').expect(hops ? 400 : 429);
});

it('reads the client address from the configured header only', async () => {
  vi.stubEnv('TRUST_PROXY_HOPS', '1');
  vi.stubEnv('CLIENT_IP_HEADER', 'CF-Connecting-IP');
  const app = createApp();
  const login = (n, ip) => request(app).post('/api/auth/login')
    .set('CF-Connecting-IP', ip).set('X-Real-IP', '198.51.100.' + n).send({});
  for (let i = 1; i <= 10; i++) await login(i, '203.0.113.1').expect(400);
  await login(11, '203.0.113.1').expect(429);
  await login(12, '203.0.113.2').expect(400);
  vi.stubEnv('CLIENT_IP_HEADER', 'x-forwarded-for');
  expect(createApp).toThrow(/CLIENT_IP_HEADER/);
});

it('rejects unsafe or missing production configuration', () => {
  vi.stubEnv('NODE_ENV', 'production');
  for (const value of [undefined, '*', 'https://*.example.test']) {
    vi.stubEnv('CORS_ORIGIN', value);
    expect(createApp).toThrow(/CORS_ORIGIN/);
  }
  vi.stubEnv('TRUST_PROXY_HOPS', 'true');
  expect(createApp).toThrow(/TRUST_PROXY_HOPS/);
  vi.stubEnv('JWT_SECRET', '');
  expect(createApp).toThrow(/JWT_SECRET/);
});

it('restricts production CORS and WebSocket upgrades to listed origins', async () => {
  const allowed = 'https://demo.example.test';
  const blocked = allowed + '.evil.test';
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('CORS_ORIGIN', 'https://other.example.test, ' + allowed);
  const app = createApp();
  const get = origin => request(app).get('/api/health').set('Origin', origin);
  await get(allowed).expect('Access-Control-Allow-Origin', allowed);
  expect((await get(blocked)).headers['access-control-allow-origin']).toBeUndefined();
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const hub = attachHub(server);
  const connect = origin => once(new WebSocket('ws://127.0.0.1:' + server.address().port + '/ws', { origin }), 'open');
  try {
    await expect(connect(blocked)).rejects.toThrow(/401/);
    await connect(allowed);
  } finally {
    for (const socket of hub.clients) socket.terminate();
    hub.close();
    server.close();
  }
});

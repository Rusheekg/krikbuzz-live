import { mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../server/app.js';

const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../client/dist');
const made = [];
const put = (name, body) => {
  const file = path.join(dist, name);
  if (existsSync(file)) return;
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, body);
  made.push(file);
};
let app;

beforeAll(() => {
  put('assets/cachetest-abc123.js', 'console.log("x");\n'.repeat(500));
  put('index.html', '<!doctype html><title>t</title>');
  put('sw.js', '// sw');
  put('manifest.webmanifest', '{}');
  app = createApp();
});
afterAll(() => made.forEach(file => rmSync(file, { force: true })));

it('caches hashed assets for a year and keeps the shell revalidated', async () => {
  const hashed = await request(app).get('/assets/cachetest-abc123.js').expect(200);
  expect(hashed.headers['cache-control']).toBe('public, max-age=31536000, immutable');
  for (const url of ['/', '/index.html', '/sw.js', '/manifest.webmanifest', '/some/spa/route']) {
    const res = await request(app).get(url).expect(200);
    expect(res.headers['cache-control']).toBe('no-cache');
  }
});

it('gzips compressible responses', async () => {
  const res = await request(app).get('/assets/cachetest-abc123.js').set('Accept-Encoding', 'gzip');
  expect(res.headers['content-encoding']).toBe('gzip');
});

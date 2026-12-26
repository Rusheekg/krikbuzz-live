import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

// Runs public/sw.js against a stub worker scope and checks what it will and will not handle.
function load() {
  const handlers = {};
  const self = { location: { origin: 'https://k.test' }, addEventListener: (t, f) => { handlers[t] = f; }, skipWaiting() {}, clients: { claim() {} } };
  const never = () => new Promise(() => {});
  new Function('self', 'caches', 'fetch', readFileSync('public/sw.js', 'utf8'))(self, { match: never, open: never, keys: never }, never);
  return handlers.fetch;
}
const handled = (url, method = 'GET', mode = 'cors') => {
  let taken = false;
  load()({ request: { url, method, mode }, respondWith: () => { taken = true; } });
  return taken;
};

it('handles the shell, and never the API, the socket, other origins or writes', () => {
  expect(handled('https://k.test/', 'GET', 'navigate')).toBe(true);
  expect(handled('https://k.test/assets/index-abc.js')).toBe(true);
  expect(handled('https://k.test/api/matches')).toBe(false);
  expect(handled('https://k.test/api/matches/x/ask', 'POST')).toBe(false);
  expect(handled('https://k.test/ws?matchId=x')).toBe(false);
  expect(handled('https://other.test/assets/a.js')).toBe(false);
  expect(handled('https://k.test/api/auth/login', 'GET', 'navigate')).toBe(false);
});

it('manifest has the icons it points to', () => {
  const m = JSON.parse(readFileSync('public/manifest.webmanifest', 'utf8'));
  expect(m.display).toBe('standalone');
  for (const i of m.icons) expect(() => readFileSync(`public${i.src}`)).not.toThrow();
});

it('shows a push as a notification and opens the match on click', async () => {
  const handlers = {};
  const shown = [];
  const opened = [];
  const self = {
    location: { origin: 'https://k.test' },
    addEventListener: (t, f) => { handlers[t] = f; },
    registration: { showNotification: (title, o) => { shown.push([title, o]); return Promise.resolve(); } },
    clients: { matchAll: async () => [], openWindow: async u => { opened.push(u); } },
  };
  new Function('self', 'caches', 'fetch', readFileSync('public/sw.js', 'utf8'))(self, {}, () => {});
  const run = async fn => { let p; fn({ waitUntil: x => { p = x; } }); await p; };
  await run(e => handlers.push({ ...e, data: { json: () => ({ title: 'Wicket', body: 'X is out', url: '/#/match/demo' }) } }));
  expect(shown[0][0]).toBe('Wicket');
  await run(e => handlers.push({ ...e, data: null })); // malformed: generic text, never throws
  expect(shown[1][0]).toBe('Krikbuzz Live');
  await run(e => handlers.notificationclick({ ...e, notification: { close() {}, data: { url: '/#/match/demo' } } }));
  expect(opened[0]).toBe('https://k.test/#/match/demo');
});

// Fake service worker registration with an in-memory push subscription, for tests.
import { vi } from 'vitest';

export function sw(get, set) {
  const make = () => ({
    endpoint: 'https://fcm.googleapis.com/x',
    toJSON: () => ({ endpoint: 'https://fcm.googleapis.com/x', expirationTime: null, keys: { p256dh: 'p', auth: 'a' } }),
    unsubscribe: vi.fn(async () => { set(null); return true; }),
  });
  const reg = { pushManager: { getSubscription: async () => get(), subscribe: vi.fn(async () => { set(make()); return get(); }) } };
  Object.defineProperty(navigator, 'serviceWorker', { value: { ready: Promise.resolve(reg) }, configurable: true });
}

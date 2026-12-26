import { useEffect, useState } from 'react';
import { fetchPushKey, removePushSubscription, savePushSubscription } from './api.js';

export const pushSupported = () =>
  typeof navigator !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

// Tags a failure with the step it happened in, so the button can say what went wrong.
const step = (name, work) => work.catch(error => { throw Object.assign(new Error(name), { step: name, cause: error }); });

// serviceWorker.ready never settles when no worker is registered (some iOS states), so time it out.
const registration = () => Promise.race([
  navigator.serviceWorker.ready,
  new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 8000)),
]);

function keyBytes(base64url) {
  const raw = atob(base64url.replaceAll('-', '+').replaceAll('_', '/').padEnd(Math.ceil(base64url.length / 4) * 4, '='));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}

// Server row and browser subscription for this device; the permission prompt only appears here.
export async function enablePush(publicKey) {
  // iOS only honours the prompt while the tap is still the active gesture, so ask before any other await.
  const permission = await step('permission', Notification.requestPermission());
  if (permission !== 'granted') return false;
  const reg = await step('service worker', registration());
  const sub = await step('browser subscription', (async () => (await reg.pushManager.getSubscription())
    ?? reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }))());
  await step('saving on the server', savePushSubscription(sub.toJSON()));
  return true;
}

export async function disablePush() {
  const sub = await (await registration()).pushManager.getSubscription();
  if (!sub) return;
  await removePushSubscription(sub.endpoint).catch(() => {});
  await sub.unsubscribe();
}

// Called on logout before the token is cleared. Never blocks logout for long.
export function forgetPush() {
  if (!pushSupported() || Notification.permission !== 'granted') return Promise.resolve();
  return Promise.race([disablePush().catch(() => {}), new Promise(r => setTimeout(r, 2000))]);
}

// status: 'hidden' (unsupported or server has no VAPID keys) | 'off' | 'on' | 'blocked' | 'busy'
export function usePush(loggedIn) {
  const [state, setState] = useState({ status: 'hidden', key: null });
  useEffect(() => {
    if (!loggedIn || !pushSupported()) { setState({ status: 'hidden', key: null }); return undefined; }
    const ctrl = new AbortController();
    (async () => {
      const key = await fetchPushKey(ctrl.signal);
      if (!key) return;
      const sub = Notification.permission === 'granted' ? await (await registration()).pushManager.getSubscription() : null;
      // Re-register this device so it belongs to the current user (shared phones, expired sessions).
      if (sub) savePushSubscription(sub.toJSON()).catch(() => {});
      setState({ key, status: Notification.permission === 'denied' ? 'blocked' : sub ? 'on' : 'off' });
    })().catch(() => {});
    return () => ctrl.abort();
  }, [loggedIn]);

  async function toggle() {
    const was = state.status;
    setState(s => ({ ...s, status: 'busy', error: null }));
    try {
      if (was === 'on') { await disablePush(); setState(s => ({ ...s, status: 'off' })); }
      else {
        const granted = await enablePush(state.key);
        setState(s => ({ ...s, status: granted ? 'on' : Notification.permission === 'denied' ? 'blocked' : 'off' }));
      }
    } catch (error) {
      setState(s => ({ ...s, status: was, error: `Could not turn on: ${error.step ?? 'turning off'} failed` }));
    }
  }
  return { status: state.status, error: state.error, toggle };
}

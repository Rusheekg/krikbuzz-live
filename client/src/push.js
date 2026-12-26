import { useEffect, useState } from 'react';
import { fetchPushKey, removePushSubscription, savePushSubscription } from './api.js';

export const pushSupported = () =>
  typeof navigator !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

const registration = () => navigator.serviceWorker.ready;

function keyBytes(base64url) {
  const raw = atob(base64url.replaceAll('-', '+').replaceAll('_', '/').padEnd(Math.ceil(base64url.length / 4) * 4, '='));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}

// Server row and browser subscription for this device; the permission prompt only appears here.
export async function enablePush(publicKey) {
  if (await Notification.requestPermission() !== 'granted') return false;
  const reg = await registration();
  const sub = (await reg.pushManager.getSubscription())
    ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
  await savePushSubscription(sub.toJSON());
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
    setState(s => ({ ...s, status: 'busy' }));
    try {
      if (was === 'on') { await disablePush(); setState(s => ({ ...s, status: 'off' })); }
      else {
        const granted = await enablePush(state.key);
        setState(s => ({ ...s, status: granted ? 'on' : Notification.permission === 'denied' ? 'blocked' : 'off' }));
      }
    } catch {
      setState(s => ({ ...s, status: was }));
    }
  }
  return { status: state.status, toggle };
}

import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import AuthBar from './AuthBar.jsx';
import { signIn, signOut } from './authStore.js';
import { sw } from './pushTestUtils.js';

const json = body => ({ ok: true, status: 200, json: async () => body });
let calls, key, sub, requestPermission;

beforeEach(() => {
  calls = [];
  key = 'BPUBLICKEY';
  sub = null;
  requestPermission = vi.fn(async () => { Notification.permission = 'granted'; return 'granted'; });
  vi.stubGlobal('Notification', Object.assign(function Notification() {}, { permission: 'default', requestPermission }));
  vi.stubGlobal('PushManager', function PushManager() {});
  sw(() => sub, s => { sub = s; });
  vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
    calls.push([init.method ?? 'GET', url, init.body && JSON.parse(init.body)]);
    return String(url).endsWith('/api/push/key') ? json({ publicKey: key }) : json({});
  }));
  signIn({ token: 't', user: { name: 'Asha', id: '1' } });
});
afterEach(() => { signOut(); vi.unstubAllGlobals(); });

it('hides the button when the server has no VAPID key', async () => {
  key = null;
  render(<AuthBar />);
  await act(() => Promise.resolve());
  expect(screen.queryByRole('button', { name: /notif/i })).toBeNull();
});

it('hides the button when the browser cannot do push', async () => {
  vi.stubGlobal('PushManager', undefined);
  delete window.PushManager;
  render(<AuthBar />);
  await act(() => Promise.resolve());
  expect(screen.queryByRole('button', { name: /notif/i })).toBeNull();
  expect(calls).toHaveLength(0);
});

it('asks permission only on tap, subscribes, and can be turned off', async () => {
  render(<AuthBar />);
  const button = await screen.findByRole('button', { name: 'Notify me' });
  expect(requestPermission).not.toHaveBeenCalled();
  fireEvent.click(button);
  expect(await screen.findByRole('button', { name: 'Notifications on' })).toHaveAttribute('aria-pressed', 'true');
  expect(requestPermission).toHaveBeenCalledOnce();
  expect(calls.find(c => c[1] === '/api/push/subscribe')[2]).toMatchObject({ endpoint: 'https://fcm.googleapis.com/x' });
  fireEvent.click(screen.getByRole('button', { name: 'Notifications on' }));
  expect(await screen.findByRole('button', { name: 'Notify me' })).toBeInTheDocument();
  expect(calls.find(c => c[1] === '/api/push/unsubscribe')[2]).toEqual({ endpoint: 'https://fcm.googleapis.com/x' });
  expect(sub).toBeNull();
});

it('logout removes this device before clearing the login', async () => {
  render(<AuthBar />);
  fireEvent.click(await screen.findByRole('button', { name: 'Notify me' }));
  await screen.findByRole('button', { name: 'Notifications on' });
  fireEvent.click(screen.getByRole('button', { name: 'Log out' }));
  expect(await screen.findByRole('button', { name: 'Log in' })).toBeInTheDocument();
  const removed = calls.find(c => c[1] === '/api/push/unsubscribe');
  expect(removed).toBeTruthy();
  expect(fetch.mock.calls.find(c => c[0] === '/api/push/unsubscribe')[1].headers.Authorization).toBe('Bearer t');
  expect(sub).toBeNull();
});

it('shows Turning on... and then names the failing step', async () => {
  render(<AuthBar />);
  const button = await screen.findByRole('button', { name: 'Notify me' });
  fetch.mockImplementation(async url => (String(url).endsWith('/api/push/key') ? json({ publicKey: key }) : { ok: false, status: 400, json: async () => ({}) }));
  fireEvent.click(button);
  await screen.findByRole('button', { name: 'Turning on...' });
  expect(await screen.findByRole('status')).toHaveTextContent('saving on the server failed');
  expect(screen.getByRole('button', { name: 'Notify me' })).toBeEnabled();
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTH_KEY, getSnapshot, getToken, sessionExpired, signIn, signOut } from './authStore.js';
import { fetchMyPredictions } from './api.js';

const session = { token: 'secret-token-value', user: { id: 'u1', name: 'Asha', email: 'a@x.test', role: 'fan' } };

beforeEach(() => signOut());
afterEach(() => vi.unstubAllGlobals());

describe('auth store', () => {
  it('stores the login, and logout removes every stored trace', () => {
    signIn(session);
    expect(JSON.parse(localStorage.getItem(AUTH_KEY)).user.name).toBe('Asha');
    expect(getToken()).toBe(session.token);
    signOut();
    expect(localStorage.getItem(AUTH_KEY)).toBeNull();
    expect(getSnapshot().auth).toBeNull();
    expect(localStorage.length).toBe(0);
  });

  it('clears token and user on a 401 and asks for a log in', async () => {
    signIn(session);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 401, json: async () => ({ error: 'Unauthorized' }) })));
    await expect(fetchMyPredictions('demo')).rejects.toMatchObject({ status: 401 });
    expect(localStorage.getItem(AUTH_KEY)).toBeNull();
    expect(getSnapshot()).toMatchObject({ auth: null, expired: true, panel: 'login' });
  });

  it('sends the bearer token and never logs it', async () => {
    const log = vi.spyOn(console, 'log');
    const err = vi.spyOn(console, 'error');
    signIn(session);
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ predictions: [] }) }));
    vi.stubGlobal('fetch', fetchMock);
    await fetchMyPredictions('demo');
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe(`Bearer ${session.token}`);
    expect(log).not.toHaveBeenCalled();
    expect(err).not.toHaveBeenCalled();
    log.mockRestore();
    err.mockRestore();
  });

  it('keeps a bad-credentials 401 from being treated as an expired session', async () => {
    sessionExpired();
    expect(getSnapshot().expired).toBe(false); // nothing to expire when logged out
  });
});

import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useMatchStream } from './useMatchStream.js';

const match = {
  id: 'demo', status: 'live', cycle: 1, innings: 1, runs: 0, wickets: 0, legal_balls: 0, target: null,
  latest_seq: 100, batting_team: 'Lions', bowling_team: 'Tigers',
};
const row = seq => ({
  seq, cycle: 1, innings: 1, over_no: 1, ball_in_over: 1, batter: 'A', bowler: 'B',
  batter_runs: 1, extra_type: null, extra_runs: 0, is_wicket: false, legal: true,
});

class FakeSocket {
  static all = [];
  constructor(url) { this.url = url; FakeSocket.all.push(this); }
  close() { this.closed = true; }
  open() { this.onopen?.(); }
  send(message) { this.onmessage?.({ data: JSON.stringify(message) }); }
  drop() { this.onclose?.(); }
}

beforeEach(() => {
  FakeSocket.all = [];
  vi.stubGlobal('WebSocket', FakeSocket);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('useMatchStream', () => {
  it('starts about 30 balls back, never at 0, and resumes from the last seq', async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useMatchStream(match));
    const first = FakeSocket.all[0];
    expect(first.url).toContain('since=70');
    act(() => first.open());
    act(() => first.send({ type: 'ball', ...row(71), scoreboard: null }));
    act(() => first.send({ type: 'ball', ...row(72), scoreboard: null }));
    expect(result.current.feed.balls.map(b => b.seq)).toEqual([71, 72]);
    act(() => first.drop());
    expect(result.current.status).toBe('reconnecting');
    act(() => vi.advanceTimersByTime(1000));
    expect(FakeSocket.all[1].url).toContain('since=72');
  });

  it('pages the REST endpoint on replay_truncated, then reconnects', async () => {
    const fetchMock = vi.fn(async url => ({
      ok: true,
      json: async () => (String(url).includes('/balls')
        ? { balls: [row(81), row(82)], next_since: 82 }
        : { matches: [{ ...match, latest_seq: 82 }] }),
    }));
    vi.stubGlobal('fetch', fetchMock);
    const { result } = renderHook(() => useMatchStream(match));
    const first = FakeSocket.all[0];
    act(() => first.open());
    act(() => first.send({ type: 'replay_truncated', next_since: 80 }));
    await waitFor(() => expect(FakeSocket.all).toHaveLength(2));
    expect(String(fetchMock.mock.calls[0][0])).toContain('since=80');
    expect(FakeSocket.all[1].url).toContain('since=82');
    expect(result.current.feed.balls.map(b => b.seq)).toEqual([81, 82]);
  });
});

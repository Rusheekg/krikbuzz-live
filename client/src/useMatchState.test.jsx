import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createBus } from './bus.js';
import { fetchState } from './api.js';
import { useMatchState } from './useMatchState.js';

vi.mock('./api.js', () => ({ fetchState: vi.fn() }));

const snap = seq => ({ latest_seq: seq });
const ball = seq => ({ type: 'ball', seq });
const defer = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

beforeEach(() => fetchState.mockReset());

describe('useMatchState', () => {
  it('balls arriving while a request is in flight cause a later request that covers them', async () => {
    const first = defer();
    fetchState.mockReturnValueOnce(first.promise).mockResolvedValue(snap(12));
    const bus = createBus();
    const { result } = renderHook(() => useMatchState('demo', bus, 0));
    act(() => { bus.emit(ball(11)); bus.emit(ball(12)); });
    await act(async () => first.resolve(snap(10)));
    await waitFor(() => expect(result.current.value.latest_seq).toBe(12));
    expect(fetchState).toHaveBeenCalledTimes(2); // coalesced: one more, not two
  });

  it('never lets an older response replace a newer one', async () => {
    const slow = defer();
    const fast = defer();
    fetchState.mockReturnValueOnce(slow.promise).mockReturnValueOnce(fast.promise);
    const bus = createBus();
    const { result } = renderHook(() => useMatchState('demo', bus, 0));
    act(() => bus.emit(ball(5)));
    await act(async () => slow.resolve(snap(9))); // starts the follow-up request
    await act(async () => fast.resolve(snap(5))); // older than what we hold
    expect(result.current.value.latest_seq).toBe(9);
  });

  it('asks again when a reply is older than the newest ball seen', async () => {
    fetchState.mockResolvedValueOnce(snap(10)).mockResolvedValueOnce(snap(10)).mockResolvedValue(snap(11));
    const bus = createBus();
    const { result } = renderHook(() => useMatchState('demo', bus, 0));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    act(() => bus.emit(ball(11)));
    await waitFor(() => expect(result.current.value.latest_seq).toBe(11));
    expect(fetchState).toHaveBeenCalledTimes(3);
  });
});

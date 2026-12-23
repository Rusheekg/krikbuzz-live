import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchState } from './api.js';
import { useBus } from './bus.js';

// Batters, bowler and innings scores from GET /state. Reloaded on start, on every
// resync and after balls and results. Calls are coalesced: while one is in flight,
// any number of new balls cause exactly one more. An older snapshot never replaces
// a newer one.
export function useMatchState(matchId, bus, resyncs) {
  const [state, setState] = useState({ status: 'loading', value: null });
  const busy = useRef(false);
  const again = useRef(false);
  const newest = useRef(-1);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const load = useCallback(async () => {
    if (busy.current) {
      again.current = true;
      return;
    }
    busy.current = true;
    try {
      do {
        again.current = false;
        try {
          const value = await fetchState(matchId);
          if (alive.current && value && value.latest_seq >= newest.current) {
            newest.current = value.latest_seq;
            setState({ status: 'ready', value });
          }
        } catch {
          if (alive.current) setState(s => (s.status === 'ready' ? s : { status: 'error', value: null }));
        }
      } while (again.current && alive.current);
    } finally {
      busy.current = false;
    }
  }, [matchId]);

  useEffect(() => { load(); }, [load, resyncs]);
  useBus(bus, message => {
    if (message.type === 'ball' || message.type === 'match_end') load();
  });
  return { ...state, reload: load };
}

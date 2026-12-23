import { useEffect, useRef, useState } from 'react';
import { fetchLeaderboard } from './api.js';
import { useBus } from './bus.js';
import { loadError } from './messages.js';

export default function Leaderboard({ matchId, bus, resyncs }) {
  const [state, setState] = useState({ status: 'loading', rows: [] });
  const [tries, setTries] = useState(0);
  const stamp = useRef(0); // bumps on every WebSocket update so a slow REST reply cannot overwrite it
  const cycle = useRef(0);

  useBus(bus, message => {
    if (message.type !== 'leaderboard' || message.cycle < cycle.current) return;
    cycle.current = message.cycle;
    stamp.current++;
    setState({ status: 'ready', rows: message.rows });
  });

  useEffect(() => {
    const ctrl = new AbortController();
    const started = stamp.current;
    fetchLeaderboard(matchId, ctrl.signal)
      .then(rows => {
        if (stamp.current === started) setState({ status: 'ready', rows });
      })
      .catch(error => {
        if (error.name === 'AbortError') return;
        setState(s => (s.status === 'ready' ? s : { status: 'error', rows: [] })); // keep what we show on a resync miss
      });
    return () => ctrl.abort();
  }, [matchId, resyncs, tries]);

  return (
    <section className="card-section" aria-labelledby="lb-heading">
      <div className="section-head">
        <h2 id="lb-heading" className="panel-title">Leaderboard</h2>
        <p className="section-sub">Prediction points, this match</p>
      </div>
      {state.status === 'loading' && (
        <div role="status" className="list-skeleton">
          <span className="sr-only">Loading leaderboard…</span>
          <span className="skeleton-row" /><span className="skeleton-row" />
        </div>
      )}
      {state.status === 'error' && (
        <div role="alert" className="notice notice-error">
          <p>{loadError.leaderboard}</p>
          <button type="button" className="btn btn-small" onClick={() => { setState({ status: 'loading', rows: [] }); setTries(t => t + 1); }}>Try again</button>
        </div>
      )}
      {state.status === 'ready' && state.rows.length === 0 && (
        <div className="empty">
          <p className="empty-title">No scores yet</p>
          <p>Predict an over to get on the board.</p>
        </div>
      )}
      {state.status === 'ready' && state.rows.length > 0 && (
        <table className="board">
          <caption className="sr-only">Prediction points this match</caption>
          <thead><tr><th scope="col" className="rank">#</th><th scope="col">Fan</th><th scope="col" className="num">Points</th></tr></thead>
          <tbody>
            {state.rows.map((r, i) => (
              <tr key={`${r.name}-${i}`} className={i === 0 ? 'is-top' : undefined}>
                <td className="rank num">{i + 1}</td><th scope="row">{r.name}</th><td className="num pts">{r.points}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

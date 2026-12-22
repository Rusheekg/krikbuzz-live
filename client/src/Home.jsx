import { useEffect, useState } from 'react';
import { fetchMatches } from './api.js';

export default function Home() {
  const [state, setState] = useState({ status: 'loading', matches: [] });
  const [tries, setTries] = useState(0);

  useEffect(() => {
    const ctrl = new AbortController();
    setState({ status: 'loading', matches: [] });
    fetchMatches(ctrl.signal)
      .then(matches => setState({ status: 'ready', matches }))
      .catch(error => {
        if (error.name !== 'AbortError') setState({ status: 'error', matches: [] });
      });
    return () => ctrl.abort();
  }, [tries]);

  return (
    <section aria-labelledby="matches-heading">
      <h1 id="matches-heading">Live matches</h1>
      {state.status === 'loading' && <p role="status" className="note">Loading matches…</p>}
      {state.status === 'error' && (
        <div role="alert" className="note error">
          <p>Could not load matches.</p>
          <button type="button" onClick={() => setTries(t => t + 1)}>Try again</button>
        </div>
      )}
      {state.status === 'ready' && state.matches.length === 0 && (
        <p className="note">No matches are on right now. Check back soon.</p>
      )}
      {state.status === 'ready' && state.matches.length > 0 && (
        <ul className="cards">
          {state.matches.map(m => (
            <li key={m.id}>
              <a className="card" href={`#/match/${encodeURIComponent(m.id)}`}>
                <span className="card-title">{m.batting_team} vs {m.bowling_team}</span>
                <span className="card-meta">
                  {m.status === 'live' ? <span className="pill live">Live</span> : <span className="pill">Break</span>}
                  {' '}Innings {m.innings} · {m.runs}/{m.wickets}
                </span>
                <span className="card-cta">Open match</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

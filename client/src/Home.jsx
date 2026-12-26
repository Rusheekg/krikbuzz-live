import { useEffect, useState } from 'react';
import { fetchMatches } from './api.js';
import { chaseOf, teamsInOrder } from './match.js';
import { scoreboardFromMatch } from './feed.js';
import { loadScores, offlineLabel, saveScores } from './offline.js';

const REFRESH_MS = 10_000;

// Without `linked` it is the same card as a plain block (match page offline: the heading is already there).
export function MatchCard({ m, offline, linked = true }) {
  const Root = linked ? 'a' : 'div';
  const live = m.status === 'live';
  const s = scoreboardFromMatch(m);
  const chase = live ? chaseOf(s) : null;
  const teams = teamsInOrder(m);
  const scoreOf = team => {
    if (team.id === m.batting_team_id) return <><span className="num team-runs">{s.runs}/{s.wickets}</span> <span className="num team-overs">({s.overs}<span className="sr-only"> overs</span>)</span></>;
    if (m.innings === 2 && m.target != null) return <span className="num team-runs">{m.target - 1}</span>;
    return <span className="team-yet">Yet to bat</span>;
  };
  return (
    <Root className="match-card" {...(linked && { href: `#/match/${encodeURIComponent(m.id)}` })}>
      <span className="match-card-top">
        <span className={`pill pill-${live && !offline ? 'live' : 'result'}`}><span className="pill-dot" aria-hidden="true" />{offline ? 'Offline' : live ? 'Live' : 'Break'}</span>
        <span className="eyebrow">Match {m.cycle} · T20 · {live ? `Innings ${m.innings}` : 'Next match soon'}</span>
      </span>
      {linked && <span className="match-card-title">{teams[0].name} v {teams[1].name}</span>}
      <span className="teams">
        {teams.map(t => (
          <span key={t.id} className={`team tone-${t.tone}${live && t.id === m.batting_team_id ? ' is-batting' : ''}`}>
            <span className="team-name">{t.name}{live && t.id === m.batting_team_id && <span className="team-flag">Batting</span>}</span>
            <span className="team-score">{scoreOf(t)}</span>
          </span>
        ))}
      </span>
      {chase && (
        <span className="match-card-line">
          {m.batting_team} need <span className="num">{chase.need}</span> from <span className="num">{chase.ballsLeft}</span> balls
        </span>
      )}
      {linked && <span className="match-card-cta">Open match centre <span aria-hidden="true">→</span></span>}
    </Root>
  );
}

export default function Home() {
  const [state, setState] = useState({ status: 'loading', matches: [] });
  const [tries, setTries] = useState(0);

  useEffect(() => {
    const ctrl = new AbortController();
    setState({ status: 'loading', matches: [] });
    fetchMatches(ctrl.signal)
      .then(matches => { saveScores(matches); setState({ status: 'ready', matches, at: Date.now() }); })
      .catch(error => {
        if (error.name === 'AbortError') return;
        const saved = loadScores();
        setState(saved ? { status: 'ready', matches: saved.matches, offlineAt: saved.at } : { status: 'error', matches: [] });
      });
    return () => ctrl.abort();
  }, [tries]);

  // Cards must follow the match centre. A failed refresh keeps the last good list.
  useEffect(() => {
    const ctrl = new AbortController();
    const timer = setInterval(() => {
      fetchMatches(ctrl.signal).then(
        matches => { saveScores(matches); setState(s => (s.status === 'ready' ? { status: 'ready', matches, at: Date.now() } : s)); },
        // Offline: keep the last list but label it, with the time it was last fresh.
        error => { if (error.name !== 'AbortError') setState(s => (s.status === 'ready' && !s.offlineAt ? { ...s, offlineAt: s.at } : s)); },
      );
    }, REFRESH_MS);
    return () => { clearInterval(timer); ctrl.abort(); };
  }, []);

  return (
    <section className="page" aria-labelledby="matches-heading">
      <header className="page-head">
        <p className="eyebrow">Cricket</p>
        <h1 id="matches-heading" className="page-title">Live matches</h1>
        <p className="page-lede">Ball-by-ball scores, over predictions, fan chat, and answers to your match questions.</p>
      </header>
      {state.status === 'loading' && (
        <div className="cards" role="status">
          <span className="sr-only">Loading matches…</span>
          <div className="match-card is-skeleton" aria-hidden="true" />
        </div>
      )}
      {state.status === 'error' && (
        <div role="alert" className="state-card">
          <p className="state-title">Could not load matches</p>
          <p>Check your connection, then try again.</p>
          <button type="button" className="btn btn-primary" onClick={() => setTries(t => t + 1)}>Try again</button>
        </div>
      )}
      {state.status === 'ready' && state.matches.length === 0 && (
        <div className="state-card">
          <p className="state-title">No matches right now</p>
          <p>The next match starts soon. Check back in a moment.</p>
          <button type="button" className="btn" onClick={() => setTries(t => t + 1)}>Refresh</button>
        </div>
      )}
      {state.offlineAt && (
        <p className="state-card" role="status">
          {offlineLabel(state.offlineAt)}. Scores are not live.{' '}
          <button type="button" className="btn" onClick={() => setTries(t => t + 1)}>Try again</button>
        </p>
      )}
      {state.status === 'ready' && state.matches.length > 0 && (
        <ul className="cards">
          {state.matches.map(m => <li key={m.id}><MatchCard m={m} offline={Boolean(state.offlineAt)} /></li>)}
        </ul>
      )}
    </section>
  );
}

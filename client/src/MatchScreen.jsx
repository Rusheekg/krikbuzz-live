import { useEffect, useMemo, useRef, useState } from 'react';
import { fetchMatches } from './api.js';
import { loadScores, loadState, offlineLabel, offlineSnapshot, saveScores } from './offline.js';
import { MatchCard } from './Home.jsx';
import ScoreBar from './ScoreBar.jsx';
import MatchHero from './MatchHero.jsx';
import Tabs, { panelId, tabId } from './Tabs.jsx';
import Feed from './Feed.jsx';
import Announcer from './Announcer.jsx';
import Predictions from './Predictions.jsx';
import Leaderboard from './Leaderboard.jsx';
import Chat from './Chat.jsx';
import Ask from './Ask.jsx';
import SummaryCard from './SummaryCard.jsx';
import { createBus, useBus } from './bus.js';
import { heroModel, momentOf, teamsInOrder } from './match.js';
import { useMatchStream } from './useMatchStream.js';
import { useMatchState } from './useMatchState.js';

export default function MatchScreen({ matchId }) {
  const [state, setState] = useState({ status: 'loading', match: null });
  const [tries, setTries] = useState(0);

  useEffect(() => {
    const ctrl = new AbortController();
    setState({ status: 'loading', match: null });
    fetchMatches(ctrl.signal)
      .then(list => {
        saveScores(list);
        const match = list.find(m => m.id === matchId);
        setState(match ? { status: 'ready', match } : { status: 'missing', match: null });
      })
      .catch(error => {
        if (error.name === 'AbortError') return;
        const saved = loadScores();
        const match = saved?.matches.find(m => m.id === matchId);
        setState(match ? { status: 'offline', match, at: saved.at } : { status: 'error', match: null });
      });
    return () => ctrl.abort();
  }, [matchId, tries]);

  if (state.status === 'ready') return <LiveMatch key={matchId} match={state.match} />;
  if (state.status === 'offline') return <OfflineMatch match={state.match} at={state.at} onRetry={() => setTries(t => t + 1)} />;
  return (
    <section className="page" aria-labelledby="match-state-heading">
      <nav className="crumbs" aria-label="Breadcrumb"><a href="#/">All matches</a></nav>
      {state.status === 'loading' && (
        <div className="hero" role="status">
          <h1 id="match-state-heading" className="eyebrow">Loading match…</h1>
          <div className="hero-skeleton" />
        </div>
      )}
      {state.status === 'error' && (
        <div className="state-card" role="alert">
          <h1 id="match-state-heading" className="state-title">Could not load this match</h1>
          <p>Check your connection, then try again.</p>
          <button type="button" className="btn btn-primary" onClick={() => setTries(t => t + 1)}>Try again</button>
        </div>
      )}
      {state.status === 'missing' && (
        <div className="state-card">
          <h1 id="match-state-heading" className="state-title">This match does not exist</h1>
          <p>It may have ended or the link is wrong.</p>
          <a className="btn btn-primary" href="#/">See live matches</a>
        </div>
      )}
    </section>
  );
}

// No socket, no polling: the last public score this device saw, labelled as old.
function OfflineMatch({ match: listed, at: listAt, onRetry }) {
  const { match, at, batters, bowler } = offlineSnapshot(listed, listAt, loadState(listed.id));
  const [a, b] = teamsInOrder(match);
  return (
    <section className="page" aria-labelledby="offline-heading">
      <nav className="crumbs" aria-label="Breadcrumb"><a href="#/">All matches</a></nav>
      <div className="state-card" role="status">
        <h1 id="offline-heading" className="state-title">{a.name} v {b.name}</h1>
        <p>{offlineLabel(at)}. Scores are not live.</p>
        <button type="button" className="btn btn-primary" onClick={onRetry}>Try again</button>
      </div>
      <MatchCard m={match} offline linked={false} />
      {(batters.length > 0 || bowler) && (
        <div className="match-card">
          {batters.length > 0 && (
            <ul aria-label="Batters" className="offline-list">
              {batters.map(b => <li key={b.name}><span>{b.name}{b.on_strike ? '*' : ''}</span> <span className="num">{b.runs} ({b.balls})</span></li>)}
            </ul>
          )}
          {bowler && <p className="match-card-line">Bowler: {bowler.name} <span className="num">{bowler.overs}-{bowler.runs}-{bowler.wickets}</span></p>}
        </div>
      )}
    </section>
  );
}

const STATUS_TEXT = {
  connecting: 'Connecting…',
  live: 'Live: updates arrive as they happen.',
  reconnecting: 'Connection lost. Reconnecting…',
};

const TABS = [
  { id: 'live', label: 'Live' },
  { id: 'predict', label: 'Predict' },
  { id: 'chat', label: 'Chat' },
  { id: 'ask', label: 'Ask' },
];
const PREFIX = 'match';

// A live wicket or boundary shows a short moment in the hero until the next ball, or 4 s
// if none comes. Replayed history never shows one.
function useMoment(bus) {
  const [moment, setMoment] = useState(null);
  const timer = useRef(0);
  useBus(bus, (message, info) => {
    if (message.type !== 'ball') return;
    clearTimeout(timer.current);
    const kind = info?.live && momentOf(message);
    if (!kind) return setMoment(null);
    setMoment({ kind, seq: message.seq, batter: message.batter });
    timer.current = setTimeout(() => setMoment(null), 4000);
  });
  useEffect(() => () => clearTimeout(timer.current), []);
  return moment;
}

// Publishes the sticky heights as CSS variables, tracks the visual viewport (phone
// keyboard) and keeps any focused element clear of the sticky bar and tabs.
function useStickyLayout(bar, tabs) {
  useEffect(() => {
    const root = document.documentElement;
    const covered = () => {
      const barBottom = bar.current?.getBoundingClientRect().bottom ?? 0;
      const t = tabs.current?.getBoundingClientRect();
      return t && t.top <= barBottom + 1 ? t.bottom : barBottom;
    };
    const measure = () => {
      const b = bar.current?.offsetHeight ?? 0;
      root.style.setProperty('--bar-h', `${b}px`);
      root.style.setProperty('--sticky-h', `${b + (tabs.current?.offsetHeight ?? 0)}px`);
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    for (const el of [bar.current, tabs.current]) if (el) observer?.observe(el);

    const vv = window.visualViewport;
    const setViewport = () => root.style.setProperty('--vvh', `${Math.round(vv.height)}px`);
    if (vv) {
      setViewport();
      vv.addEventListener('resize', setViewport);
    }

    const onFocus = event => {
      const el = event.target;
      if (!(el instanceof Element) || bar.current?.contains(el) || tabs.current?.contains(el)) return;
      const rect = el.getBoundingClientRect();
      if (!rect.width && !rect.height) return; // not laid out
      const limit = covered() + 8;
      if (rect.top < limit) window.scrollBy(0, rect.top - limit);
    };
    document.addEventListener('focusin', onFocus);
    return () => {
      observer?.disconnect();
      vv?.removeEventListener('resize', setViewport);
      document.removeEventListener('focusin', onFocus);
      for (const name of ['--bar-h', '--sticky-h', '--vvh']) root.style.removeProperty(name);
    };
  }, [bar, tabs]);
}

function LiveMatch({ match }) {
  const bus = useMemo(createBus, []);
  const { feed, status, retry, resyncs } = useMatchStream(match, (message, info) => bus.emit(message, info));
  const details = useMatchState(match.id, bus, resyncs);
  const moment = useMoment(bus);
  const [tab, setTab] = useState('live');
  const bar = useRef(null);
  const tabs = useRef(null);
  const panels = useRef(null);
  useStickyLayout(bar, tabs);
  const behind = Boolean(details.value) && details.value.latest_seq !== feed.scoreSeq;
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    setExpired(false);
    if (!behind) return undefined;
    const timer = setTimeout(() => setExpired(true), 2000);
    return () => clearTimeout(timer);
  }, [behind, details.value?.latest_seq]); // restarts only when a new snapshot arrives, not per ball
  const model = heroModel(match, feed, details.value, expired);

  function choose(id) {
    setTab(id);
    // A reader deep in one panel lands at the start of the next, just under the bars.
    const top = panels.current?.getBoundingClientRect().top;
    const stuck = (bar.current?.offsetHeight ?? 0) + (tabs.current?.offsetHeight ?? 0);
    if (top != null && top < stuck) window.scrollBy(0, top - stuck);
  }

  const panel = (id, children) => (
    <div
      role="tabpanel" id={panelId(PREFIX, id)} aria-labelledby={tabId(PREFIX, id)} tabIndex={0}
      hidden={tab !== id} className={`tabpanel tabpanel-${id}`}
    >
      {children}
    </div>
  );

  return (
    <>
      <ScoreBar ref={bar} model={model} status={status} onRetry={retry} />
      <p className="sr-only" role="status" aria-live="polite">{STATUS_TEXT[status]}</p>
      <Announcer bus={bus} match={match} />
      <nav className="crumbs" aria-label="Breadcrumb"><a href="#/">All matches</a></nav>
      <MatchHero match={match} model={model} ended={feed.ended} details={details.status} moment={moment} />
      {details.value && <SummaryCard matchId={match.id} cycle={details.value.cycle} innings={details.value.innings} status={details.value.status} />}
      <div ref={tabs} className="tabs-wrap">
        <Tabs tabs={TABS} active={tab} onChange={choose} label="Match sections" prefix={PREFIX} />
      </div>
      <div ref={panels} className="panels">
        {panel('live', <Feed feed={feed} status={status} match={match} />)}
        {panel('predict', <>
          <Predictions matchId={match.id} bus={bus} resyncs={resyncs} />
          <Leaderboard matchId={match.id} bus={bus} resyncs={resyncs} />
        </>)}
        {panel('chat', <Chat matchId={match.id} bus={bus} resyncs={resyncs} active={tab === 'chat'} />)}
        {panel('ask', <Ask matchId={match.id} active={tab === 'ask'} />)}
      </div>
    </>
  );
}

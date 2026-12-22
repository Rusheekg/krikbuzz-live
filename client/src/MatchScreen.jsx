import { useEffect, useMemo, useState } from 'react';
import { fetchMatches } from './api.js';
import Scoreboard from './Scoreboard.jsx';
import Feed from './Feed.jsx';
import Announcer from './Announcer.jsx';
import Predictions from './Predictions.jsx';
import Leaderboard from './Leaderboard.jsx';
import Chat from './Chat.jsx';
import Ask from './Ask.jsx';
import { createBus } from './bus.js';
import { useMatchStream } from './useMatchStream.js';

export default function MatchScreen({ matchId }) {
  const [state, setState] = useState({ status: 'loading', match: null });
  const [tries, setTries] = useState(0);

  useEffect(() => {
    const ctrl = new AbortController();
    setState({ status: 'loading', match: null });
    fetchMatches(ctrl.signal)
      .then(list => {
        const match = list.find(m => m.id === matchId);
        setState(match ? { status: 'ready', match } : { status: 'missing', match: null });
      })
      .catch(error => {
        if (error.name !== 'AbortError') setState({ status: 'error', match: null });
      });
    return () => ctrl.abort();
  }, [matchId, tries]);

  return (
    <section aria-label="Match">
      <p><a href="#/">&larr; All matches</a></p>
      {state.status === 'loading' && <p role="status" className="note">Loading match…</p>}
      {state.status === 'error' && (
        <div role="alert" className="note error">
          <p>Could not load this match.</p>
          <button type="button" onClick={() => setTries(t => t + 1)}>Try again</button>
        </div>
      )}
      {state.status === 'missing' && <p className="note">This match does not exist.</p>}
      {state.status === 'ready' && <LiveMatch key={matchId} match={state.match} />}
    </section>
  );
}

const STATUS_TEXT = {
  connecting: 'Connecting…',
  live: 'Live: updates arrive as they happen.',
  reconnecting: 'Connection lost. Reconnecting…',
};

function LiveMatch({ match }) {
  const bus = useMemo(createBus, []);
  const { feed, status, retry, resyncs } = useMatchStream(match, (message, info) => bus.emit(message, info));
  return (
    <>
      <h1>{match.batting_team} vs {match.bowling_team}</h1>
      <Scoreboard feed={feed} match={match} />
      <p className={`conn ${status}`} role="status" aria-live="polite">{STATUS_TEXT[status]}</p>
      <Announcer bus={bus} match={match} />
      <Predictions matchId={match.id} bus={bus} resyncs={resyncs} />
      <Feed feed={feed} status={status} onRetry={retry} match={match} />
      <Leaderboard matchId={match.id} bus={bus} resyncs={resyncs} />
      <Chat matchId={match.id} bus={bus} resyncs={resyncs} />
      <Ask matchId={match.id} />
    </>
  );
}

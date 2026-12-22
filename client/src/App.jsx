import { useEffect, useState } from 'react';
import Home from './Home.jsx';
import MatchScreen from './MatchScreen.jsx';
import AuthBar from './AuthBar.jsx';
import AuthPanel from './AuthPanel.jsx';

function routeFromHash() {
  const m = /^#\/match\/([^/]+)$/.exec(location.hash);
  return m ? decodeURIComponent(m[1]) : null;
}

export default function App() {
  const [matchId, setMatchId] = useState(routeFromHash);
  useEffect(() => {
    const onHash = () => setMatchId(routeFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <header className="top">
        <a className="brand" href="#/" aria-label="Krikbuzz Live home">Krikbuzz <span>Live</span></a>
        <AuthBar />
      </header>
      <AuthPanel />
      <main id="main" tabIndex={-1}>
        {matchId ? <MatchScreen matchId={matchId} /> : <Home />}
      </main>
    </>
  );
}

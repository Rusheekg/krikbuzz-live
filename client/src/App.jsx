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
      {/* The sheet makes this shell inert while it is open. */}
      <div id="app-shell">
        <a className="skip" href="#main">Skip to content</a>
        <header className="top">
          <div className="top-inner">
            <a className="brand" href="#/" aria-label="Krikbuzz Live home">
              <span className="brand-mark" aria-hidden="true" />
              <span className="brand-word">Krikbuzz</span>
              <span className="brand-live">Live</span>
            </a>
            <AuthBar />
          </div>
        </header>
        <main id="main" tabIndex={-1}>
          {matchId ? <MatchScreen matchId={matchId} /> : <Home />}
        </main>
      </div>
      <AuthPanel />
    </>
  );
}

import { useEffect, useState } from 'react';
import BallChip from './BallChip.jsx';
import { ballLabel, ballOutcome, battingTeamName } from './feed.js';
import { groupFeed } from './match.js';

function OverSummary({ over, current }) {
  if (current) return <span className="over-sum">This over · <span className="num">{over.runs}</span> so far</span>;
  if (!over.whole) return <span className="over-sum">Earlier balls not shown</span>;
  return (
    <span className="over-sum">
      <span className="num">{over.runs}</span> run{over.runs === 1 ? '' : 's'}
      {over.wickets > 0 && <> · <span className="num">{over.wickets}</span> wkt{over.wickets === 1 ? '' : 's'}</>}
    </span>
  );
}

// The server writes a line within about 10 s of the ball. Some balls never reach us with one,
// so the placeholder gives up instead of promising forever.
export const COMMENTARY_WAIT_MS = 15000;

function AwaitingCommentary() {
  const [waiting, setWaiting] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setWaiting(false), COMMENTARY_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);
  return waiting ? <p className="hint">Commentary coming…</p> : null;
}

// The ball list is deliberately not a live region: a ball every three seconds would
// flood a screen reader. Key moments are announced by <Announcer /> instead.
// Newest first, grouped by match, innings and over, at most FEED_LIMIT balls.
export default function Feed({ feed, status, match }) {
  const groups = groupFeed(feed.balls);
  const waiting = groups.length === 0 && (status !== 'live' || feed.lastSeq < feed.scoreSeq);
  const cycles = [...new Set(groups.map(g => g.cycle))];

  return (
    <section className="feed" aria-labelledby="feed-heading">
      <h2 id="feed-heading" className="panel-title">Ball by ball</h2>
      {waiting && (
        <div className="feed-skeleton" role="status">
          <p className="note-quiet">Loading recent balls…</p>
          <span className="skeleton-row" /><span className="skeleton-row" /><span className="skeleton-row" />
        </div>
      )}
      {!waiting && groups.length === 0 && (
        <div className="empty">
          <p className="empty-title">No balls yet</p>
          <p>The next delivery appears here as soon as it is bowled.</p>
        </div>
      )}
      {cycles.map(cycle => (
        <section key={cycle} className="feed-match" aria-labelledby={`feed-match-${cycle}`}>
          <h3 id={`feed-match-${cycle}`} className="feed-match-title">Match {cycle}</h3>
          {groups.filter(g => g.cycle === cycle).map(inn => (
            <section key={inn.key} className="feed-innings" aria-labelledby={`feed-inn-${inn.key}`}>
              <h4 id={`feed-inn-${inn.key}`} className="feed-innings-title">
                Innings {inn.innings}{match ? ` · ${battingTeamName(match, inn.cycle, inn.innings)} batting` : ''}
              </h4>
              <ol className="overs" aria-label={`Ball by ball commentary, innings ${inn.innings}`}>
                {inn.overs.map((over, i) => (
                  <li key={over.key} className="over">
                    <h5 className="over-head">
                      <span className="over-no">Over {over.over_no}</span>
                      <span className="sr-only">, bowled by </span>
                      <span className="over-bowler">{over.bowler}</span>
                      <span className="sr-only">, </span>
                      <OverSummary over={over} current={groups[0] === inn && i === 0 && over.legal < 6 && !feed.ended} />
                    </h5>
                    <ol className="balls" aria-label={`Over ${over.over_no} balls`}>
                      {over.balls.map(b => {
                        const out = ballOutcome(b);
                        return (
                          <li key={b.seq} data-seq={b.seq} className={`ball ball-${out.tone}`}>
                            <span className="ball-no num">{ballLabel(b)}</span>
                            <BallChip ball={b} decorative />
                            <div className="ball-body">
                              <p className="ball-line">
                                <span className="ball-who">{b.bowler} to {b.batter}</span>
                                <span className="ball-result">{out.text}</span>
                              </p>
                              {b.commentary ? (
                                <p className="ball-commentary">
                                  {b.commentary.source === 'llm' && (
                                    <>
                                      <span className="ai-label" aria-hidden="true">AI</span>
                                      <span className="sr-only">AI-generated commentary: </span>
                                    </>
                                  )}
                                  {b.commentary.text}
                                </p>
                              ) : <AwaitingCommentary />}
                            </div>
                          </li>
                        );
                      })}
                    </ol>
                  </li>
                ))}
              </ol>
            </section>
          ))}
        </section>
      ))}
    </section>
  );
}

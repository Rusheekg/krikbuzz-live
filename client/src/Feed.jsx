import { ballLabel, ballOutcome } from './feed.js';

// The ball list is deliberately not a live region: a ball every three seconds would
// flood a screen reader. Key moments are announced by <Announcer /> instead.
export default function Feed({ feed, status, onRetry }) {
  const items = [...feed.balls].reverse(); // newest first
  const waiting = status === 'connecting' && items.length === 0;

  return (
    <section className="feed" aria-labelledby="feed-heading">
      <h2 id="feed-heading">Ball by ball</h2>
      {status === 'reconnecting' && (
        <div className="note error">
          <p>Connection lost. Reconnecting from the last ball you saw…</p>
          <button type="button" onClick={onRetry}>Retry now</button>
        </div>
      )}
      {waiting && <p role="status" className="note">Loading recent balls…</p>}
      {status === 'live' && items.length === 0 && (
        <p className="note">No balls yet. The next delivery appears here.</p>
      )}
      <ol aria-label="Ball by ball commentary" className="balls">
        {items.map(b => {
          const out = ballOutcome(b);
          return (
            <li key={b.seq} data-seq={b.seq} className={`ball ${out.tone}`}>
              <span className="ball-over">{ballLabel(b)}</span>
              <span className="ball-text">
                <strong>{b.bowler}</strong> to <strong>{b.batter}</strong>
              </span>
              <span className="ball-result">{out.text}</span>
              {b.commentary && <p className="ball-commentary">{b.commentary.text}</p>}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

import { forwardRef } from 'react';
import Ticker from './Ticker.jsx';
import { rate } from './match.js';

// Short labels so the score never has to give way; the notice row spells out a reconnect.
const PILL = { live: 'Live', connecting: 'Joining', reconnecting: 'Offline' };

// Compact sticky summary: connection, batting team, score, overs, then target and
// required rate in a chase (current rate otherwise). The hero below has the detail.
const ScoreBar = forwardRef(function ScoreBar({ model, status, onRetry }, ref) {
  const pill = model?.ended && status === 'live' ? 'Result' : PILL[status];
  const s = model?.scoreboard;
  return (
    <section ref={ref} className="scorebar" aria-label="Score summary">
      <div className="scorebar-inner">
        <span className={`pill pill-${model?.ended && status === 'live' ? 'result' : status}`}>
          <span className="pill-dot" aria-hidden="true" />{pill}
        </span>
        {s ? (
          <>
            <p className={`sb-score tone-${model.batting.tone}`}>
              <span className="sb-team">{model.batting.name}</span>
              <span className="sb-line">
                <Ticker className="sb-runs num" value={`${s.runs}/${s.wickets}`} />
                <span className="sb-overs num">
                  <span className="sr-only">after </span>{s.overs}<span className="sr-only"> overs</span>
                </span>
              </span>
            </p>
            <dl className="sb-side">
              {model.chase ? (
                <>
                  <div><dt>Target</dt><dd className="num">{model.chase.target}</dd></div>
                  <div><dt><abbr title="Required run rate">RRR</abbr></dt><dd className="num">{rate(model.chase.rrr)}</dd></div>
                </>
              ) : (
                <div><dt><abbr title="Current run rate">CRR</abbr></dt><dd className="num">{rate(s.run_rate)}</dd></div>
              )}
            </dl>
          </>
        ) : (
          <p className="sb-score sb-wait">Loading score…</p>
        )}
      </div>
      {status === 'reconnecting' && (
        <div className="sb-notice">
          <p>Connection lost. Reconnecting from the last ball you saw…</p>
          <button type="button" className="btn btn-small" onClick={onRetry}>Retry now</button>
        </div>
      )}
    </section>
  );
});

export default ScoreBar;

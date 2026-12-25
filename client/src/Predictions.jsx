import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchMyPredictions, fetchTarget, postPrediction } from './api.js';
import { LoginPrompt } from './AuthBar.jsx';
import { useAuth } from './authStore.js';
import { useBus } from './bus.js';
import { loadError, predictionError } from './messages.js';

const BUCKETS = [['0-5', '0–5'], ['6-10', '6–10'], ['11+', '11+']];
const label = bucket => BUCKETS.find(([value]) => value === bucket)?.[1] ?? bucket;

function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'], v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

function describe(p) {
  if (p.status === 'scored') {
    return p.actual_runs == null
      ? 'Scored: 0 points. The over was never bowled.'
      : `Scored: ${p.points} point${p.points === 1 ? '' : 's'}. The over had ${p.actual_runs} runs.`;
  }
  if (p.status === 'locked') return 'Locked. The over has started, so points come when it ends.';
  return 'Saved. It is locked in and cannot be changed. Points come when the over ends.';
}

export default function Predictions({ matchId, bus, resyncs }) {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const [target, setTarget] = useState({ status: 'loading', value: null });
  const [mine, setMine] = useState({ status: 'idle', list: [] });
  const [submit, setSubmit] = useState({ busy: false, error: '' });
  const targetRef = useRef(null);
  const loads = useRef({ target: 0, mine: 0 });

  const loadTarget = useCallback(() => {
    const run = ++loads.current.target;
    return fetchTarget(matchId)
      .then(value => {
        if (run !== loads.current.target) return;
        targetRef.current = value;
        setTarget({ status: 'ready', value });
      })
      .catch(() => {
        if (run === loads.current.target) setTarget(t => (t.status === 'ready' ? t : { status: 'error', value: null }));
      });
  }, [matchId]);

  const loadMine = useCallback(() => {
    if (!userId) return Promise.resolve();
    const run = ++loads.current.mine;
    return fetchMyPredictions(matchId)
      .then(list => {
        if (run === loads.current.mine) setMine({ status: 'ready', list });
      })
      .catch(() => {
        if (run === loads.current.mine) setMine(m => (m.status === 'ready' ? m : { status: 'error', list: [] }));
      });
  }, [matchId, userId]);

  // Initial load and every reconnect.
  useEffect(() => { loadTarget(); }, [loadTarget, resyncs]);
  useEffect(() => {
    loads.current.mine++; // drop a reply that belongs to the previous user
    setMine({ status: userId ? 'loading' : 'idle', list: [] });
    setSubmit({ busy: false, error: '' });
    loadMine();
  }, [loadMine, resyncs, userId]);

  useBus(bus, message => {
    if (message.type === 'ball') {
      const t = targetRef.current;
      // A ball in the target over (or a new innings or match) moves the target and locks my pick.
      if (!t || message.cycle !== t.cycle || message.innings !== t.innings || message.over_no >= t.over) {
        loadTarget();
        loadMine();
      }
    } else if (message.type === 'over_scored') {
      loadMine();
    } else if (message.type === 'match_end') {
      loadTarget();
      loadMine();
    }
  });


  // Remember each pick's last status so the open -> locked change can animate once.
  const seen = useRef(new Map());
  const [justLocked, setJustLocked] = useState(null);
  useEffect(() => {
    for (const p of mine.list) {
      if (seen.current.get(p.id) === 'open' && p.status === 'locked') setJustLocked(p.id);
      seen.current.set(p.id, p.status);
    }
  }, [mine.list]);

  // The pick buttons disappear once a pick is saved, so focus moves to the saved pick.
  const pickEl = useRef(null);
  const focusPick = useRef(false);
  useEffect(() => {
    if (focusPick.current && pickEl.current) {
      focusPick.current = false;
      pickEl.current.focus();
    }
  });

  const t = target.value;
  const myPick = t && mine.list.find(p => p.innings === t.innings && p.over_no === t.over);
  const history = [...mine.list].reverse().slice(0, 5);

  async function pick(bucket) {
    setSubmit({ busy: true, error: '' });
    try {
      const prediction = await postPrediction(matchId, { innings: t.innings, over: t.over, bucket });
      setMine(m => ({ status: 'ready', list: [...m.list.filter(p => p.id !== prediction.id), {
        id: prediction.id, cycle: prediction.cycle, innings: prediction.innings, over_no: prediction.over_no,
        bucket: prediction.bucket, status: prediction.status, actual_runs: prediction.actual_runs,
        points: prediction.points, scored_at: prediction.scored_at, created_at: prediction.created_at,
      }] }));
      setSubmit({ busy: false, error: '' });
      focusPick.current = true;
    } catch (error) {
      setSubmit({ busy: false, error: predictionError(error) });
      if (error.status === 409) { loadTarget(); loadMine(); }
    }
  }

  return (
    <section className="card-section" aria-labelledby="pred-heading">
      <div className="section-head">
        <h2 id="pred-heading" className="panel-title">Predict the over</h2>
        <p className="section-sub">Exact range 10 points, next range 3.</p>
      </div>
      {target.status === 'loading' && (
        <div role="status" className="buckets is-skeleton" aria-label="Loading the next over…">
          <span /><span /><span />
        </div>
      )}
      {target.status === 'error' && (
        <div role="alert" className="notice notice-error">
          <p>Could not load the next over.</p>
          <button type="button" className="btn btn-small" onClick={loadTarget}>Try again</button>
        </div>
      )}
      {target.status === 'ready' && !t && (
        <div className="empty">
          <p className="empty-title">Predictions are closed</p>
          <p>No over is open for predictions right now. The next match starts soon.</p>
        </div>
      )}
      {t && (
        <>
          <p className="pred-target">
            Next: <strong>{ordinal(t.over)} over</strong> of innings {t.innings}. How many runs will it have?
          </p>
          {!myPick && <p className="note-quiet">Locks at the first ball of over {t.over}.</p>}
          <p className="note-quiet">If the innings ends mid-over, your pick is scored on the runs made in that part of the over.</p>
          {myPick ? (
            <div role="status" ref={pickEl} tabIndex={-1} className="pick-wrap">
              <div key={`${myPick.id}-${myPick.status}`}
                className={`pick pick-${myPick.status}${justLocked === myPick.id && myPick.status === 'locked' ? ' just-locked' : ''}`}>
                <StatusIcon status={myPick.status} />
                <p className="pick-text">
                  Your pick for over {t.over}: <strong>{label(myPick.bucket)} runs</strong>. {describe(myPick)}
                </p>
              </div>
            </div>
          ) : !user ? (
            <>
              <div className="buckets" role="group" aria-label={`Runs in over ${t.over}`}>
                {BUCKETS.map(([value, text]) => (
                  <button key={value} type="button" className="bucket" disabled>
                    <span className="bucket-range num">{text}</span><span className="bucket-unit" aria-hidden="true">runs</span>
                  </button>
                ))}
              </div>
              <LoginPrompt what="predict" />
            </>
          ) : (
            <fieldset className="buckets-set" disabled={submit.busy}>
              <legend className="sr-only">Runs in over {t.over}</legend>
              <div className="buckets">
                {BUCKETS.map(([value, text]) => (
                  <button key={value} type="button" className="bucket" onClick={() => pick(value)} aria-label={`${text} runs`}>
                    <span className="bucket-range num">{text}</span><span className="bucket-unit" aria-hidden="true">runs</span>
                  </button>
                ))}
              </div>
            </fieldset>
          )}
        </>
      )}
      {submit.error && <p role="alert" className="notice notice-error">{submit.error}</p>}
      {user && mine.status === 'loading' && <p role="status" className="note-quiet">Loading your predictions…</p>}
      {user && mine.status === 'error' && (
        <div role="alert" className="notice notice-error">
          <p>{loadError.predictions}</p>
          <button type="button" className="btn btn-small" onClick={loadMine}>Try again</button>
        </div>
      )}
      {user && mine.status === 'ready' && history.length === 0 && (
        <p className="note-quiet">You have not predicted any overs this match yet.</p>
      )}
      {user && history.length > 0 && (
        <>
          <h3 className="sub-title">Your predictions</h3>
          <ul className="picks">
            {history.map(p => (
              <li key={p.id} className={`picks-row pick-${p.status}`}>
                <StatusIcon status={p.status} />
                <span className="picks-text">
                  <strong>Over {p.over_no}</strong> (innings {p.innings}): {label(p.bucket)} runs. {describe(p)}
                </span>
                {p.status === 'scored' && <span className="picks-points num" aria-hidden="true">+{p.points}</span>}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

// Saved (open) and locked: closed padlock, since a saved pick cannot change. Scored: tick. Text always says the same.
function StatusIcon({ status }) {
  return (
    <span className={`status-icon status-${status}`} aria-hidden="true">
      <svg viewBox="0 0 24 24" width="18" height="18" focusable="false">
        {status === 'scored' ? (
          <path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        ) : (
          <>
            <path className="shackle" d="M8 11V7a4 4 0 0 1 8 0v4"
              fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            <rect x="5" y="11" width="14" height="10" rx="2.5" fill="currentColor" />
          </>
        )}
      </svg>
    </span>
  );
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchMyPredictions, fetchTarget, postPrediction } from './api.js';
import { LoginPrompt } from './AuthBar.jsx';
import { useAuth } from './authStore.js';
import { useBus } from './bus.js';
import { loadError, predictionError } from './messages.js';

const BUCKETS = [['0-5', '0–5'], ['6-10', '6–10'], ['11+', '11+']];
const label = bucket => BUCKETS.find(([value]) => value === bucket)?.[1] ?? bucket;

function describe(p) {
  if (p.status === 'scored') {
    return p.actual_runs == null
      ? 'Scored: 0 points. The over was never bowled.'
      : `Scored: ${p.points} point${p.points === 1 ? '' : 's'}. The over had ${p.actual_runs} runs.`;
  }
  if (p.status === 'locked') return 'Locked. The over has started, so points come when it ends.';
  return 'Open. It locks when the first ball of the over is bowled.';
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
    } catch (error) {
      setSubmit({ busy: false, error: predictionError(error) });
      if (error.status === 409) { loadTarget(); loadMine(); }
    }
  }

  return (
    <section className="panel" aria-labelledby="pred-heading">
      <h2 id="pred-heading">Predict the over</h2>
      {target.status === 'loading' && <p role="status" className="note">Loading the next over…</p>}
      {target.status === 'error' && (
        <div role="alert" className="note error">
          <p>Could not load the next over.</p>
          <button type="button" onClick={loadTarget}>Try again</button>
        </div>
      )}
      {target.status === 'ready' && !t && (
        <p className="note">No over is open for predictions right now. The next match starts soon.</p>
      )}
      {t && (
        <>
          <p>
            Next over: <strong>over {t.over}</strong> of innings {t.innings}. How many runs will it have?
            Exact range 10 points, next range 3.
          </p>
          {myPick ? (
            <p className="pick" role="status">
              Your pick for over {t.over}: <strong>{label(myPick.bucket)} runs</strong>. {describe(myPick)}
            </p>
          ) : !user ? (
            <>
              <div className="buckets" role="group" aria-label={`Runs in over ${t.over}`}>
                {BUCKETS.map(([value, text]) => <button key={value} type="button" disabled>{text}</button>)}
              </div>
              <LoginPrompt what="predict" />
            </>
          ) : (
            <fieldset className="buckets-set" disabled={submit.busy}>
              <legend className="sr-only">Runs in over {t.over}</legend>
              <div className="buckets">
                {BUCKETS.map(([value, text]) => (
                  <button key={value} type="button" onClick={() => pick(value)} aria-label={`${text} runs`}>{text}</button>
                ))}
              </div>
            </fieldset>
          )}
        </>
      )}
      {submit.error && <p role="alert" className="note error">{submit.error}</p>}
      {user && mine.status === 'loading' && <p role="status" className="note">Loading your predictions…</p>}
      {user && mine.status === 'error' && (
        <div role="alert" className="note error">
          <p>{loadError.predictions}</p>
          <button type="button" onClick={loadMine}>Try again</button>
        </div>
      )}
      {user && mine.status === 'ready' && history.length === 0 && (
        <p className="note">You have not predicted any overs this match yet.</p>
      )}
      {user && history.length > 0 && (
        <>
          <h3>Your predictions</h3>
          <ul className="picks">
            {history.map(p => (
              <li key={p.id}>
                <strong>Over {p.over_no}</strong> (innings {p.innings}): {label(p.bucket)} runs. {describe(p)}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

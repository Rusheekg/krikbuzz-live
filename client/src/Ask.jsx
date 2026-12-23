import { useId, useState } from 'react';
import { postAsk } from './api.js';
import { askError } from './messages.js';

// [question sent, short chip label]. Each label is part of its question, so the
// accessible name (the full question) contains the visible text.
export const EXAMPLES = [
  ['Who is the top scorer?', 'Top scorer'],
  ['Who is the top wicket taker?', 'Top wicket taker'],
  ['What is the score?', 'Score'],
  ['What is the run rate?', 'Run rate'],
  ['How many runs in the last over?', 'Last over'],
  ['Who is batting?', 'Batting'],
  ['Who is leading the leaderboard?', 'Leaderboard'],
];

export default function Ask({ matchId }) {
  const id = useId();
  const [question, setQuestion] = useState('');
  const [state, setState] = useState({ status: 'idle', asked: '', result: null, error: '' });

  async function ask(text) {
    const q = text.trim();
    if (!q) {
      setState({ status: 'error', asked: '', result: null, error: 'Type a question first.' });
      return;
    }
    setState({ status: 'loading', asked: q, result: null, error: '' });
    try {
      const result = await postAsk(matchId, q);
      setState({ status: 'done', asked: q, result, error: '' });
    } catch (error) {
      setState({ status: 'error', asked: q, result: null, error: askError(error) });
    }
  }

  const { status, result } = state;
  return (
    <section className="card-section ask" aria-labelledby="ask-heading">
      <div className="section-head">
        <h2 id="ask-heading" className="panel-title">Ask the match</h2>
        <p className="section-sub">Answers come from this match&apos;s scores, balls and leaderboard.</p>
      </div>
      <form onSubmit={e => { e.preventDefault(); ask(question); }} noValidate className="ask-form">
        <label htmlFor={`${id}-q`}>Your question</label>
        <div className="inline-form">
          <input id={`${id}-q`} value={question} onChange={e => setQuestion(e.target.value)} autoComplete="off"
            maxLength={200} placeholder="Who is the top scorer?" enterKeyHint="search" />
          <button type="submit" className="btn btn-primary" disabled={status === 'loading'}>Ask</button>
        </div>
      </form>
      <div className="answer" role="status" aria-live="polite">
        {status === 'loading' && (
          <div className="answer-card is-loading">
            <p className="asked">You asked: {state.asked}</p>
            <p className="answer-wait">Looking at the match data…</p>
          </div>
        )}
        {status === 'error' && <p className="notice notice-error">{state.error}</p>}
        {status === 'done' && result.grounded && (
          <div className="answer-card">
            <p className="asked">You asked: {state.asked}</p>
            <p className="answer-text">{result.answer}</p>
            <p className="badge badge-ok">
              <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" focusable="false">
                <path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              Grounded: worked out from the match data
            </p>
          </div>
        )}
        {status === 'done' && !result.grounded && (
          <div className="answer-card is-unsupported">
            <p className="asked">You asked: {state.asked}</p>
            <p className="answer-text">The match data cannot answer that. I only answer from this match&apos;s scores, balls and leaderboard.</p>
            <p className="badge badge-warn">Not grounded: no answer given</p>
          </div>
        )}
      </div>
      <p className="label" id={`${id}-ex`}>Try an example</p>
      <ul className="chips" aria-labelledby={`${id}-ex`}>
        {EXAMPLES.map(([q, short]) => (
          <li key={q}>
            <button type="button" className="chip-btn" aria-label={q} disabled={status === 'loading'}
              onClick={() => { setQuestion(q); ask(q); }}>{short}</button>
          </li>
        ))}
      </ul>
    </section>
  );
}

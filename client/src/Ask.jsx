import { useId, useState } from 'react';
import { postAsk } from './api.js';
import { askError } from './messages.js';

export const EXAMPLES = [
  'Who is the top scorer?',
  'Who is the top wicket taker?',
  'What is the score?',
  'What is the run rate?',
  'How many runs in the last over?',
  'Who is batting?',
  'Who is leading the leaderboard?',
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
    <section className="panel" aria-labelledby="ask-heading">
      <h2 id="ask-heading">Ask the match</h2>
      <form onSubmit={e => { e.preventDefault(); ask(question); }} noValidate>
        <label htmlFor={`${id}-q`}>Your question</label>
        <div className="row nowrap">
          <input id={`${id}-q`} value={question} onChange={e => setQuestion(e.target.value)} autoComplete="off"
            maxLength={200} placeholder="Who is the top scorer?" />
          <button type="submit" className="primary" disabled={status === 'loading'}>Ask</button>
        </div>
      </form>
      <p className="hint" id={`${id}-ex`}>Try an example:</p>
      <ul className="chips" aria-labelledby={`${id}-ex`}>
        {EXAMPLES.map(q => (
          <li key={q}>
            <button type="button" disabled={status === 'loading'} onClick={() => { setQuestion(q); ask(q); }}>{q}</button>
          </li>
        ))}
      </ul>
      <div className="answer" role="status" aria-live="polite">
        {status === 'loading' && <p>Looking at the match data…</p>}
        {status === 'error' && <p className="note error">{state.error}</p>}
        {status === 'done' && result.grounded && (
          <div className="answer-card">
            <p className="asked">You asked: {state.asked}</p>
            <p className="answer-text">{result.answer}</p>
            <p className="tag ok">Grounded: worked out from the match data</p>
          </div>
        )}
        {status === 'done' && !result.grounded && (
          <div className="answer-card unsupported">
            <p className="asked">You asked: {state.asked}</p>
            <p className="answer-text">The match data cannot answer that. I only answer from this match&apos;s scores, balls and leaderboard.</p>
            <p className="tag warn">Not grounded: no answer given</p>
          </div>
        )}
      </div>
    </section>
  );
}

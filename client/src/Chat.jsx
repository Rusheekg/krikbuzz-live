import { useEffect, useId, useRef, useState } from 'react';
import { fetchChat, postChat } from './api.js';
import { LoginPrompt } from './AuthBar.jsx';
import { useAuth } from './authStore.js';
import { useBus } from './bus.js';
import { chatError, loadError } from './messages.js';

const KEEP = 100;

// Unique by id, oldest first.
function merge(list, incoming) {
  const byId = new Map(list.map(m => [m.id, m]));
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => a.id - b.id).slice(-KEEP);
}

const time = iso => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
};

export default function Chat({ matchId, bus, resyncs }) {
  const { user } = useAuth();
  const id = useId();
  const [state, setState] = useState({ status: 'loading', messages: [] });
  const [tries, setTries] = useState(0);
  const [text, setText] = useState('');
  const [send, setSend] = useState({ busy: false, error: '' });
  const log = useRef(null);
  const stick = useRef(true);

  useBus(bus, message => {
    if (message.type !== 'chat') return;
    setState(s => ({ status: 'ready', messages: merge(s.messages, [message]) }));
  });

  useEffect(() => {
    const ctrl = new AbortController();
    fetchChat(matchId, ctrl.signal)
      .then(messages => setState(s => ({ status: 'ready', messages: merge(s.messages, messages) })))
      .catch(error => {
        if (error.name === 'AbortError') return;
        setState(s => (s.status === 'ready' ? s : { status: 'error', messages: [] }));
      });
    return () => ctrl.abort();
  }, [matchId, resyncs, tries]);

  // Follow new messages only while the reader is already at the bottom.
  useEffect(() => {
    const el = log.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [state.messages]);

  async function submit(event) {
    event.preventDefault();
    const body = text.trim();
    if (!body) {
      setSend({ busy: false, error: 'Type a message before you send.' });
      return;
    }
    setSend({ busy: true, error: '' });
    try {
      const message = await postChat(matchId, body);
      // The WebSocket copy has the same id, so whichever arrives second changes nothing.
      setState(s => ({ status: 'ready', messages: merge(s.messages, [{
        id: Number(message.id), user: user?.name ?? 'You', text: message.text, created_at: message.created_at,
      }]) }));
      setText('');
      setSend({ busy: false, error: '' });
    } catch (error) {
      setSend({ busy: false, error: chatError(error) }); // keep the text so it can be edited
    }
  }

  return (
    <section className="panel" aria-labelledby="chat-heading">
      <h2 id="chat-heading">Fan chat</h2>
      {state.status === 'loading' && <p role="status" className="note">Loading chat…</p>}
      {state.status === 'error' && (
        <div role="alert" className="note error">
          <p>{loadError.chat}</p>
          <button type="button" onClick={() => { setState({ status: 'loading', messages: [] }); setTries(t => t + 1); }}>Try again</button>
        </div>
      )}
      {state.status === 'ready' && state.messages.length === 0 && (
        <p className="note">No messages yet. Say hello.</p>
      )}
      <div
        ref={log} className={`chat-log${state.messages.length ? '' : ' is-empty'}`} role="log" aria-live="polite" aria-relevant="additions"
        aria-label="Chat messages" tabIndex={state.messages.length ? 0 : -1}
        onScroll={e => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}
      >
        <ul>
          {state.messages.map(m => (
            <li key={m.id}>
              <strong>{m.user}</strong> <span className="time">{time(m.created_at)}</span>
              <span className="chat-text">{m.text}</span>
            </li>
          ))}
        </ul>
      </div>
      {user ? (
        <form onSubmit={submit} className="chat-form" noValidate>
          <label htmlFor={`${id}-msg`}>Your message</label>
          <div className="row nowrap">
            <input id={`${id}-msg`} value={text} maxLength={300} onChange={e => setText(e.target.value)}
              autoComplete="off" aria-describedby={send.error ? `${id}-err` : undefined} aria-invalid={Boolean(send.error)} />
            <button type="submit" className="primary" disabled={send.busy}>{send.busy ? 'Sending…' : 'Send'}</button>
          </div>
          {send.error && <p id={`${id}-err`} role="alert" className="field-error">{send.error}</p>}
        </form>
      ) : (
        <LoginPrompt what="chat" />
      )}
    </section>
  );
}

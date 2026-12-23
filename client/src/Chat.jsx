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

export default function Chat({ matchId, bus, resyncs, active = true }) {
  const { user } = useAuth();
  const id = useId();
  const [state, setState] = useState({ status: 'loading', messages: [] });
  const [tries, setTries] = useState(0);
  const [text, setText] = useState('');
  const [send, setSend] = useState({ busy: false, error: '' });
  const log = useRef(null);
  const stick = useRef(true);
  const pinnedAt = useRef(0); // scrollTop we last set ourselves
  const section = useRef(null);
  const input = useRef(null);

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

  // Follow new messages only while the reader is at the bottom. A hidden panel has
  // no height, so this also runs when the Chat tab is shown again.
  const toNewest = () => {
    const el = log.current;
    if (!el || !stick.current) return;
    el.scrollTop = el.scrollHeight;
    pinnedAt.current = el.scrollTop;
  };
  useEffect(toNewest, [state.messages, active]);

  // Scroll events arrive a frame late, after more messages may have rendered, so
  // distance from the bottom alone is not proof the reader scrolled up. Only a move
  // above where we pinned it is.
  function onScroll(event) {
    const el = event.currentTarget;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 40) stick.current = true;
    else if (el.scrollTop < pinnedAt.current - 1) stick.current = false;
  }

  // The chat card is as tall as the visible screen under the sticky bars. While
  // typing, line it up under the bars so the composer sits just above the phone
  // keyboard, and keep it there as the keyboard opens or closes.
  function alignToScreen() {
    const rect = section.current?.getBoundingClientRect();
    if (!rect?.height) return;
    const sticky = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sticky-h')) || 0;
    const delta = rect.top - sticky - 8;
    if (Math.abs(delta) > 2) window.scrollBy(0, delta);
  }
  // The log changes height when the keyboard opens, the composer shows an error or
  // the tab is shown again. A reader at the bottom stays at the bottom.
  useEffect(() => {
    const el = log.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => toNewest());
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return undefined;
    const onResize = () => {
      if (document.activeElement !== input.current) return;
      alignToScreen();
      toNewest();
    };
    vv.addEventListener('resize', onResize);
    return () => vv.removeEventListener('resize', onResize);
  }, []);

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
    <section ref={section} className="chat" aria-labelledby="chat-heading">
      <div className="section-head">
        <h2 id="chat-heading" className="panel-title">Fan chat</h2>
        <p className="section-sub">Keep it friendly. Messages are moderated.</p>
      </div>
      <div className="chat-frame">
        <div className="chat-viewport">
          <div
            ref={log} className="chat-log" role="log" aria-live="polite" aria-relevant="additions"
            aria-label="Chat messages" tabIndex={state.messages.length ? 0 : -1}
            onScroll={onScroll}
          >
            <ul className="msgs">
              {state.messages.map(m => (
                <li key={m.id} className="msg">
                  <span className="avatar" aria-hidden="true">{String(m.user).trim().charAt(0).toUpperCase() || '?'}</span>
                  <div className="msg-body">
                    <p className="msg-meta"><strong className="msg-user">{m.user}</strong> <span className="time">{time(m.created_at)}</span></p>
                    <p className="msg-text">{m.text}</p>
                  </div>
                </li>
              ))}
            </ul>
          </div>
          {state.status === 'loading' && <p role="status" className="chat-overlay">Loading chat…</p>}
          {state.status === 'error' && (
            <div role="alert" className="chat-overlay">
              <p>{loadError.chat}</p>
              <button type="button" className="btn btn-small" onClick={() => { setState({ status: 'loading', messages: [] }); setTries(t => t + 1); }}>Try again</button>
            </div>
          )}
          {state.status === 'ready' && state.messages.length === 0 && (
            <div className="chat-overlay">
              <p className="empty-title">No messages yet</p>
              <p>Say hello to the other fans.</p>
            </div>
          )}
        </div>
        <div className="chat-composer">
          {user ? (
            <form onSubmit={submit} className="chat-form" noValidate>
              <label htmlFor={`${id}-msg`} className="sr-only">Your message</label>
              <div className="inline-form">
                <input id={`${id}-msg`} ref={input} value={text} maxLength={300} onChange={e => setText(e.target.value)}
                  onFocus={() => { toNewest(); alignToScreen(); }}
                  placeholder="Message the fans" autoComplete="off" enterKeyHint="send"
                  aria-describedby={send.error ? `${id}-err` : undefined} aria-invalid={Boolean(send.error)} />
                <button type="submit" className="btn btn-primary" disabled={send.busy}>{send.busy ? 'Sending…' : 'Send'}</button>
              </div>
              {send.error && <p id={`${id}-err`} role="alert" className="field-error">{send.error}</p>}
            </form>
          ) : (
            <LoginPrompt what="chat" />
          )}
        </div>
      </div>
    </section>
  );
}

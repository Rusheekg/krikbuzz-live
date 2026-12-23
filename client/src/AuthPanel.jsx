import { useEffect, useId, useRef, useState } from 'react';
import { login, signup } from './api.js';
import { closePanel, openPanel, signIn, useAuthState } from './authStore.js';
import { authError } from './messages.js';

const EMAIL = /^\S+@\S+\.\S+$/;
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function check(mode, { name, email, password }) {
  const problems = {};
  if (mode === 'signup' && !name.trim()) problems.name = 'Enter your name.';
  if (!EMAIL.test(email.trim())) problems.email = 'Enter a valid email address.';
  if (mode === 'signup') {
    if (password.length < 8 || !/\p{L}/u.test(password) || !/[0-9]/.test(password)) {
      problems.password = 'Use at least 8 characters with a letter and a digit.';
    }
  } else if (!password) problems.password = 'Enter your password.';
  return problems;
}

// Focus goes back where it came from. If that control is gone (it was a "Log in"
// prompt that a successful log in replaced), the open match section takes it.
function returnFocus(opener) {
  const usable = opener instanceof HTMLElement && opener.isConnected && opener !== document.body &&
    !opener.disabled && !opener.closest('[inert], [hidden]');
  const target = usable ? opener
    : document.querySelector('[role="tabpanel"]:not([hidden])') ?? document.getElementById('main');
  target?.focus();
}

// A modal sheet above the match, never replacing it: opening, closing or failing
// here leaves the live match view mounted and running underneath.
export default function AuthPanel() {
  const { panel, expired } = useAuthState();
  if (!panel) return null;
  return <AuthSheet mode={panel} expired={expired} />;
}

function AuthSheet({ mode, expired }) {
  const [opener] = useState(() => document.activeElement); // read before any child takes focus
  const sheet = useRef(null);
  const titleId = useId();
  const signingUp = mode === 'signup';

  useEffect(() => {
    const shell = document.getElementById('app-shell');
    shell?.setAttribute('inert', '');
    document.body.classList.add('sheet-open');

    function onKeyDown(event) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closePanel();
        return;
      }
      if (event.key !== 'Tab' || !sheet.current) return;
      const items = [...sheet.current.querySelectorAll(FOCUSABLE)].filter(el => !el.closest('[hidden]'));
      if (!items.length) return;
      const [first, last] = [items[0], items.at(-1)];
      const inside = sheet.current.contains(document.activeElement);
      if (event.shiftKey && (!inside || document.activeElement === first)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (!inside || document.activeElement === last)) {
        event.preventDefault();
        first.focus();
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      shell?.removeAttribute('inert');
      document.body.classList.remove('sheet-open');
      returnFocus(opener);
    };
  }, [opener]);

  return (
    <div className="sheet-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) closePanel(); }}>
      <section ref={sheet} className="sheet" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="sheet-head">
          <h2 id={titleId} className="sheet-title">{signingUp ? 'Sign up' : 'Log in'}</h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={closePanel}>
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
              <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        <AuthForm key={mode} mode={mode} expired={expired} />
      </section>
    </div>
  );
}

function AuthForm({ mode, expired }) {
  const id = useId();
  const [fields, setFields] = useState({ name: '', email: '', password: '' });
  const [problems, setProblems] = useState({});
  const [serverError, setServerError] = useState('');
  const [busy, setBusy] = useState(false);
  const first = useRef(null);
  const signingUp = mode === 'signup';

  useEffect(() => { first.current?.focus(); }, []);

  const set = key => event => setFields(f => ({ ...f, [key]: event.target.value }));

  async function submit(event) {
    event.preventDefault();
    const found = check(mode, fields);
    setProblems(found);
    setServerError('');
    if (Object.keys(found).length) return;
    setBusy(true);
    try {
      const body = { email: fields.email.trim(), password: fields.password };
      const session = signingUp ? await signup({ ...body, name: fields.name.trim() }) : await login(body);
      signIn(session); // also closes the sheet
    } catch (error) {
      setServerError(authError(error, mode));
      setBusy(false);
    }
  }

  const err = key => (problems[key] ? `${id}-${key}-err` : undefined);

  return (
    <>
      <p className="sheet-lede">
        {signingUp ? 'Create a free account to predict overs and chat with other fans.' : 'Welcome back. Log in to predict and chat.'}
      </p>
      {expired && !signingUp && (
        <p role="status" className="notice notice-warn">Your session ended. Log in again to predict and chat. The match keeps running.</p>
      )}
      <form onSubmit={submit} noValidate className="form">
        {signingUp && (
          <div className="field">
            <label htmlFor={`${id}-name`}>Name</label>
            <input id={`${id}-name`} ref={first} value={fields.name} onChange={set('name')} autoComplete="name"
              aria-invalid={Boolean(problems.name)} aria-describedby={err('name')} />
            {problems.name && <p id={err('name')} className="field-error">{problems.name}</p>}
          </div>
        )}
        <div className="field">
          <label htmlFor={`${id}-email`}>Email</label>
          <input id={`${id}-email`} ref={signingUp ? undefined : first} type="email" inputMode="email"
            value={fields.email} onChange={set('email')} autoComplete="email"
            aria-invalid={Boolean(problems.email)} aria-describedby={err('email')} />
          {problems.email && <p id={err('email')} className="field-error">{problems.email}</p>}
        </div>
        <div className="field">
          <label htmlFor={`${id}-password`}>Password</label>
          <input id={`${id}-password`} type="password" value={fields.password} onChange={set('password')}
            autoComplete={signingUp ? 'new-password' : 'current-password'}
            aria-invalid={Boolean(problems.password)}
            aria-describedby={[err('password'), signingUp ? `${id}-hint` : null].filter(Boolean).join(' ') || undefined} />
          {signingUp && <p id={`${id}-hint`} className="hint">At least 8 characters, with a letter and a digit.</p>}
          {problems.password && <p id={err('password')} className="field-error">{problems.password}</p>}
        </div>
        {serverError && <p role="alert" className="notice notice-error">{serverError}</p>}
        <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
          {busy ? 'Please wait…' : signingUp ? 'Create account' : 'Log in'}
        </button>
      </form>
      <p className="switch">
        {signingUp ? 'Already have an account? ' : 'New here? '}
        <button type="button" className="btn-link" onClick={() => openPanel(signingUp ? 'login' : 'signup')}>
          {signingUp ? 'Log in' : 'Sign up'}
        </button>
      </p>
    </>
  );
}

import { useEffect, useId, useRef, useState } from 'react';
import { login, signup } from './api.js';
import { closePanel, openPanel, signIn, useAuthState } from './authStore.js';
import { authError } from './messages.js';

const EMAIL = /^\S+@\S+\.\S+$/;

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

// Sits above the match, never replaces it: opening, closing or failing here
// leaves the live match view mounted and running.
export default function AuthPanel() {
  const { panel, expired } = useAuthState();
  if (!panel) return null;
  return <AuthForm key={panel} mode={panel} expired={expired} />;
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
      signIn(session); // also closes the panel
    } catch (error) {
      setServerError(authError(error, mode));
      setBusy(false);
    }
  }

  const err = key => (problems[key] ? `${id}-${key}-err` : undefined);

  return (
    <section className="auth-panel" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{signingUp ? 'Sign up' : 'Log in'}</h2>
      {expired && !signingUp && (
        <p role="status" className="note">Your session ended. Log in again to predict and chat. The match keeps running.</p>
      )}
      <form onSubmit={submit} noValidate>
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
        {serverError && <p role="alert" className="note error">{serverError}</p>}
        <div className="row">
          <button type="submit" className="primary" disabled={busy}>
            {busy ? 'Please wait…' : signingUp ? 'Create account' : 'Log in'}
          </button>
          <button type="button" onClick={closePanel}>Cancel</button>
        </div>
      </form>
      <p className="switch">
        {signingUp ? 'Already have an account? ' : 'New here? '}
        <button type="button" className="link" onClick={() => openPanel(signingUp ? 'login' : 'signup')}>
          {signingUp ? 'Log in' : 'Sign up'}
        </button>
      </p>
    </section>
  );
}

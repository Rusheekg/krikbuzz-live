import { openPanel, signOut, useAuthState } from './authStore.js';
import { forgetPush, usePush } from './push.js';

async function logout() {
  await forgetPush(); // needs the token, so it runs before signOut
  signOut();
  document.getElementById('main')?.focus({ preventScroll: true }); // the button is gone
}

function NotifyButton({ loggedIn }) {
  const { status, error, toggle } = usePush(loggedIn);
  if (status === 'hidden') return null;
  const on = status === 'on';
  return (
    <>
    <button
      type="button" className="btn btn-quiet btn-small" onClick={toggle} aria-pressed={on}
      disabled={status === 'busy' || status === 'blocked'}
      title={status === 'blocked' ? 'Notifications are blocked in your browser settings' : undefined}
    >
      {status === 'busy' ? 'Turning on...' : on ? 'Notifications on' : status === 'blocked' ? 'Notifications blocked' : 'Notify me'}
    </button>
    <span role="status" className="notify-err">{error}</span>
    </>
  );
}

export default function AuthBar() {
  const { auth } = useAuthState();
  if (auth) {
    return (
      <div className="authbar">
        <span className="who" aria-label={`Logged in as ${auth.user.name}`}>
          <span className="avatar" aria-hidden="true">{auth.user.name.trim().charAt(0).toUpperCase()}</span>
          <span className="who-name">{auth.user.name}</span>
        </span>
        <NotifyButton loggedIn />
        <button type="button" className="btn btn-quiet btn-small" onClick={logout}>Log out</button>
      </div>
    );
  }
  return (
    <div className="authbar">
      <button type="button" className="btn btn-quiet btn-small" onClick={() => openPanel('login')}>Log in</button>
      <button type="button" className="btn btn-primary btn-small" onClick={() => openPanel('signup')}>Sign up</button>
    </div>
  );
}

// Shown in place of a control that needs an account.
export function LoginPrompt({ what }) {
  return (
    <div className="login-prompt">
      <p>Log in to {what}. You can still watch everything.</p>
      <div className="login-actions">
        <button type="button" className="btn btn-primary" onClick={() => openPanel('login')}>Log in</button>
        <button type="button" className="btn" onClick={() => openPanel('signup')}>Sign up</button>
      </div>
    </div>
  );
}

import { openPanel, signOut, useAuthState } from './authStore.js';

function logout() {
  signOut();
  document.getElementById('main')?.focus({ preventScroll: true }); // the button is gone
}

export default function AuthBar() {
  const { auth } = useAuthState();
  if (auth) {
    return (
      <div className="authbar">
        <span className="who" aria-label={`Logged in as ${auth.user.name}`}>{auth.user.name}</span>
        <button type="button" className="ghost" onClick={logout}>Log out</button>
      </div>
    );
  }
  return (
    <div className="authbar">
      <button type="button" className="ghost" onClick={() => openPanel('login')}>Log in</button>
      <button type="button" className="ghost" onClick={() => openPanel('signup')}>Sign up</button>
    </div>
  );
}

// Shown in place of a control that needs an account.
export function LoginPrompt({ what }) {
  return (
    <p className="login-prompt">
      <span>Log in to {what}. You can still watch everything.</span>
      <button type="button" className="primary" onClick={() => openPanel('login')}>Log in</button>
      <button type="button" onClick={() => openPanel('signup')}>Sign up</button>
    </p>
  );
}

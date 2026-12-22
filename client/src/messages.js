// Server errors in plain words. Each helper takes the ApiError thrown by api.js.
const unreachable = 'We could not reach the server. Check your connection and try again.';
const generic = 'Something went wrong. Please try again.';

export function authError(error, mode) {
  switch (error.status) {
    case 0: return unreachable;
    case 400: return mode === 'signup'
      ? 'Check your details. Use a valid email and a password of at least 8 characters with a letter and a digit.'
      : 'Check your details. Enter a valid email and your password.';
    case 401: return 'That email and password do not match. Check them and try again.';
    case 409: return 'That email already has an account. Log in instead.';
    case 429: return 'Too many attempts. Wait a minute and try again.';
    default: return generic;
  }
}

export function predictionError(error) {
  switch (error.status) {
    case 0: return unreachable;
    case 401: return 'Your session ended. Log in again to predict.';
    case 409:
      if (error.code === 'duplicate' || /duplicate/i.test(error.message)) {
        return 'You already predicted this over. A pick cannot be changed.';
      }
      return 'That over has already started, so predictions for it are locked. Pick the next over instead.';
    case 400: return 'That prediction was not valid. Choose one of the three run ranges.';
    default: return generic;
  }
}

export function chatError(error) {
  switch (error.status) {
    case 0: return unreachable;
    case 401: return 'Your session ended. Log in again to chat.';
    case 422: return 'That message was blocked because it looks abusive. Please keep the chat friendly.';
    case 429: return 'You are sending messages too fast. Wait a few seconds and try again.';
    case 400: return 'Type a message before you send.';
    default: return generic;
  }
}

export function askError(error) {
  switch (error.status) {
    case 0: return unreachable;
    case 429: return 'You have asked too many questions. Wait a minute and try again.';
    case 400: return 'Type a question first.';
    default: return generic;
  }
}

export const loadError = {
  leaderboard: 'Could not load the leaderboard.',
  chat: 'Could not load the chat.',
  predictions: 'Could not load your predictions.',
};

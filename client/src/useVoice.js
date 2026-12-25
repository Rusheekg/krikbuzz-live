// Voice for "Ask the match": one-shot speech recognition and reading an answer aloud,
// both with the browser's own speech APIs.
import { useEffect, useRef, useState } from 'react';

export const LISTEN_MS = 8000;
const NOTHING = 'Nothing was heard. Try again, or use the keyboard mic.';
const MESSAGES = {
  'not-allowed': 'Microphone permission was denied. Allow it in your browser settings, or type your question.',
  'no-speech': NOTHING,
  aborted: NOTHING, // our own aborts detach first, so this one came from the browser
  'audio-capture': 'No microphone was found. You can type your question instead.',
};
MESSAGES['service-not-allowed'] = MESSAGES['not-allowed'];
const FAILED = 'Voice input did not work. Try again, or type your question.';

// iPhone, iPad and iPod. iPadOS calls itself a Mac, but real Macs have no touch points.
const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

// `onWords` sees the words as they are spoken, `onHeard` gets them once at the end.
export function useVoice(onWords, onHeard) {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [error, setError] = useState('');
  const session = useRef(null); // { rec, timer, end } while listening
  const utterance = useRef(null);

  // Detaches before aborting, so nothing from an old recognition is heard again.
  function release() {
    const current = session.current;
    if (!current) return;
    session.current = null;
    clearTimeout(current.timer);
    current.rec.onresult = current.rec.onerror = current.rec.onend = null;
    current.rec.abort();
  }

  // Cancels listening and reading without a message: the user moved on.
  function stop() {
    release();
    if (utterance.current) {
      utterance.current = null;
      window.speechSynthesis?.cancel();
    }
    setListening(false);
    setSpeaking(false);
    setError('');
  }

  function listen() {
    stop();
    if (!isIOS()) window.speechSynthesis?.cancel();
    const rec = new Recognition();
    rec.lang = 'en-IN';
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    let words = '';
    // Every way of ending comes here once: send the words, or say why there are none.
    const end = (message = NOTHING) => {
      release();
      setListening(false);
      if (words) onHeard(words);
      else setError(message);
    };
    rec.onresult = event => {
      const results = Array.from(event.results);
      const text = results.map(r => r[0].transcript).join('').trim();
      if (!text) return;
      words = text;
      onWords(text);
      if (results.every(r => r.isFinal)) end();
    };
    rec.onerror = event => end(MESSAGES[event.error] ?? FAILED);
    rec.onend = () => end();
    session.current = { rec, end, timer: setTimeout(end, LISTEN_MS) };
    try {
      rec.start();
      setListening(true);
    } catch {
      end(FAILED);
    }
  }

  // The Stop listening button: finish with whatever was heard.
  const finish = () => session.current?.end();

  function speak(text) {
    // iOS: no reading aloud. Voice input stopped working after the first spoken answer there.
    if (isIOS() || !window.speechSynthesis || !window.SpeechSynthesisUtterance) return;
    const line = new window.SpeechSynthesisUtterance(text);
    line.lang = 'en-IN';
    line.onend = line.onerror = () => {
      if (utterance.current !== line) return;
      utterance.current = null;
      setSpeaking(false);
    };
    utterance.current = line;
    setSpeaking(true);
    window.speechSynthesis.speak(line);
  }

  const latestStop = useRef(stop);
  useEffect(() => { latestStop.current = stop; });
  useEffect(() => () => latestStop.current(), []);

  return { supported: Boolean(Recognition), listening, speaking, error, listen, finish, speak, stop };
}

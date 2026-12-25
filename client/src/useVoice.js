// Voice for "Ask the match": one-shot speech recognition and reading an answer aloud,
// both with the browser's own speech APIs.
import { useEffect, useRef, useState } from 'react';

export const LISTEN_MS = 8000; // from the browser's audiostart
export const START_MS = 5000; // how long to wait for audiostart
export const QUIET_MS = 1500; // no new words after some were heard
const RETRY_MS = 2000; // a session that ends this fast with nothing is retried once
const NOTHING = 'Nothing was heard. Try again, or use the keyboard mic.';
const MESSAGES = {
  'not-allowed': 'Microphone permission was denied. Allow it in your browser settings, or type your question.',
  'no-speech': NOTHING,
  aborted: NOTHING, // our own aborts detach first, so this one came from the browser
  'audio-capture': 'No microphone was found. You can type your question instead.',
};
MESSAGES['service-not-allowed'] = MESSAGES['not-allowed'];
const FAILED = 'Voice input did not work. Try again, or type your question.';
const NO_AUDIO = 'The microphone did not start. Try again, or use the keyboard mic.';

// iPhone, iPad and iPod. iPadOS calls itself a Mac, but real Macs have no touch points.
const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

// `onWords` sees the words as they are spoken, `onHeard` gets them once at the end.
export function useVoice(onWords, onHeard) {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const debugging = new URLSearchParams(window.location.search).get('voicedebug') === '1';
  const [listening, setListening] = useState(false);
  const [started, setStarted] = useState(false); // the browser has the microphone
  const [speaking, setSpeaking] = useState(false);
  const [error, setError] = useState('');
  const [events, setEvents] = useState([]);
  const session = useRef(null); // { rec, timers, end } while listening
  const utterance = useRef(null);
  const tapped = useRef(0);

  // Debug lines hold event names, error codes and times only: never what was said.
  function note(name) {
    if (debugging) setEvents(list => [...list, `${name} +${Date.now() - tapped.current}ms`]);
  }

  // Detaches before aborting, so nothing from an old recognition is heard again.
  function release() {
    const current = session.current;
    if (!current) return;
    session.current = null;
    Object.values(current.timers).forEach(clearTimeout);
    current.rec.onresult = current.rec.onerror = current.rec.onend = null;
    current.rec.onaudiostart = current.rec.onspeechstart = null;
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
    setStarted(false);
    setSpeaking(false);
    setError('');
  }

  function listen() {
    stop();
    if (!isIOS()) window.speechSynthesis?.cancel();
    tapped.current = Date.now();
    setEvents([]);
    note('tap');
    begin(false);
  }

  function begin(retried) {
    const rec = new Recognition();
    rec.lang = 'en-IN';
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    const began = Date.now();
    const timers = {};
    let words = '';
    // Every way of ending comes here once: send the words, retry once, or say why there are none.
    const end = (message = NOTHING, final = false) => {
      if (session.current?.rec !== rec) return;
      release();
      if (words) {
        note('submit');
        setListening(false);
        setStarted(false);
        onHeard(words);
      } else if (!retried && !final && Date.now() - began < RETRY_MS) {
        note('retry');
        setStarted(false);
        begin(true);
      } else {
        setListening(false);
        setStarted(false);
        setError(message);
      }
    };
    const audioStarted = () => {
      if (session.current?.rec !== rec || timers.listen) return;
      clearTimeout(timers.start);
      timers.listen = setTimeout(() => { note('listen limit'); end(); }, LISTEN_MS);
      setStarted(true);
    };
    rec.onaudiostart = () => { note('audiostart'); audioStarted(); };
    rec.onspeechstart = () => note('speechstart');
    rec.onresult = event => {
      const results = Array.from(event.results);
      const text = results.map(r => r[0].transcript).join('').trim();
      if (!text) return;
      const final = results.every(r => r.isFinal);
      note(final ? 'result final' : 'result');
      audioStarted(); // some browsers skip audiostart
      words = text;
      onWords(text);
      clearTimeout(timers.quiet);
      if (final) end();
      else timers.quiet = setTimeout(() => { note('quiet'); end(); }, QUIET_MS);
    };
    rec.onerror = event => {
      note(`error ${event.error}`);
      const denied = event.error === 'not-allowed' || event.error === 'service-not-allowed';
      end(MESSAGES[event.error] ?? FAILED, denied);
    };
    rec.onend = () => { note('end'); end(); };
    timers.start = setTimeout(() => { note('start limit'); end(NO_AUDIO); }, START_MS);
    session.current = { rec, end, timers };
    try {
      rec.start();
      note('start');
      setListening(true);
    } catch {
      end(FAILED, true);
    }
  }

  // The Stop listening button: finish with whatever was heard, never retry.
  const finish = () => session.current?.end(NOTHING, true);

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

  return {
    supported: Boolean(Recognition), listening, started, speaking, error, listen, finish, speak, stop,
    debug: debugging ? events : null,
  };
}

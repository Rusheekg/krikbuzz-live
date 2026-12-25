// Voice for "Ask the match": one-shot speech recognition and reading an answer aloud,
// both with the browser's own speech APIs.
import { useEffect, useRef, useState } from 'react';

const MESSAGES = {
  'not-allowed': 'Microphone permission was denied. Allow it in your browser settings, or type your question.',
  'no-speech': 'Nothing was heard. Try again, or type your question.',
  'audio-capture': 'No microphone was found. You can type your question instead.',
};
MESSAGES['service-not-allowed'] = MESSAGES['not-allowed'];
const FAILED = 'Voice input did not work. Try again, or type your question.';

export function useVoice(onHeard) {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [error, setError] = useState('');
  const recognition = useRef(null);
  const utterance = useRef(null);

  // Stops listening and reading. Late events from either are then ignored.
  function stop() {
    const rec = recognition.current;
    recognition.current = null;
    rec?.abort();
    if (utterance.current) {
      utterance.current = null;
      window.speechSynthesis.cancel();
    }
    setListening(false);
    setSpeaking(false);
    setError('');
  }

  function listen() {
    stop();
    let settled = false; // a result or an error has already been reported
    const rec = new Recognition();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    const done = message => {
      if (recognition.current !== rec) return;
      settled = true;
      recognition.current = null;
      setListening(false);
      setError(message);
    };
    rec.onresult = event => {
      const text = event.results[0]?.[0]?.transcript.trim();
      if (recognition.current !== rec || !text) return;
      done('');
      onHeard(text);
    };
    rec.onerror = event => done(event.error === 'aborted' ? '' : MESSAGES[event.error] ?? FAILED);
    rec.onend = () => { if (!settled) done(MESSAGES['no-speech']); };
    recognition.current = rec;
    try {
      rec.start();
      setListening(true);
    } catch {
      done(FAILED);
    }
  }

  function speak(text) {
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) return;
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

  return { supported: Boolean(Recognition), listening, speaking, error, listen, speak, stop };
}

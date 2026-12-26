import { useRef, useState } from 'react';
import { announceBall, announceOver, resultText } from './feed.js';
import { useBus } from './bus.js';

const JOIN_MS = 1000;

// Hidden polite region. Only wickets, fours, sixes, over ends and match results are
// spoken, and never replayed history. Everything else stays silent.
export default function Announcer({ bus, match }) {
  const [spoken, setSpoken] = useState({ text: '', n: 0 });
  const at = useRef(0);
  // Lines within JOIN_MS are joined, so a wicket on the last ball is not replaced by "Over complete".
  // n lets a repeated line be read again.
  const setText = text => {
    const now = Date.now();
    const join = now - at.current < JOIN_MS;
    at.current = now;
    setSpoken(s => ({ text: join && s.text ? `${s.text} ${text}` : text, n: s.n + 1 }));
  };
  useBus(bus, (message, info) => {
    if (!info?.live) return;
    if (message.type === 'ball') {
      const line = announceBall(message);
      if (line) setText(line);
    } else if (message.type === 'over_scored') {
      setText(announceOver(message));
    } else if (message.type === 'match_end') {
      setText(resultText(match, message) ?? 'Match over.');
    }
  });
  return <div className="sr-only" role="status" aria-live="polite" aria-atomic="true" data-testid="announcer">{spoken.text}{spoken.n % 2 ? '' : '\u200b'}</div>;
}

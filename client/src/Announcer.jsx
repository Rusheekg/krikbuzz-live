import { useState } from 'react';
import { announceBall, announceOver, resultText } from './feed.js';
import { useBus } from './bus.js';

// Hidden polite region. Only wickets, fours, sixes, over ends and match results are
// spoken, and never replayed history. Everything else stays silent.
export default function Announcer({ bus, match }) {
  const [spoken, setSpoken] = useState({ text: '', n: 0 });
  const setText = text => setSpoken(s => ({ text, n: s.n + 1 })); // n lets a repeated line be read again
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

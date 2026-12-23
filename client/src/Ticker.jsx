import { useEffect, useRef, useState } from 'react';

// Shows a value and plays a short tick when it changes (never on first render).
// The animation is CSS only, so prefers-reduced-motion switches it off.
export default function Ticker({ value, className = '' }) {
  const previous = useRef(value);
  const [changes, setChanges] = useState(0);
  useEffect(() => {
    if (previous.current === value) return;
    previous.current = value;
    setChanges(n => n + 1);
  }, [value]);
  return <span key={changes} className={`${className}${changes ? ' tick' : ''}`}>{value}</span>;
}

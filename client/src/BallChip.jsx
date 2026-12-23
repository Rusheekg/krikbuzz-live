import { ballChip } from './match.js';

// One delivery as a small marker. The marker text is hidden from screen readers and
// its label is read instead, so "W" is announced as "Wicket" and "wd" as "Wide, 1 run".
// `decorative` hides the whole chip where the same outcome is already written out.
export default function BallChip({ ball, fresh = false, decorative = false }) {
  const chip = ballChip(ball);
  return (
    <span className={`chip chip-${chip.kind}${fresh ? ' is-fresh' : ''}`} aria-hidden={decorative || undefined}>
      <span aria-hidden="true">{chip.text}</span>
      {!decorative && <span className="sr-only">{chip.label}</span>}
    </span>
  );
}

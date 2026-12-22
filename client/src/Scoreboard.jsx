import { battingTeamName, resultText } from './feed.js';

const fixed = n => (n == null ? '–' : n.toFixed(2));

// Compact and sticky: stays at the top of the screen while the rest scrolls.
export default function Scoreboard({ feed, match }) {
  const { scoreboard: s, scoreMeta, ended } = feed;
  if (!s) return <p role="status" className="note">Loading scoreboard…</p>;
  const batting = battingTeamName(match, scoreMeta.cycle, scoreMeta.innings);
  const chasing = s.target != null;
  const result = resultText(match, ended);

  return (
    <section className="scoreboard" aria-label="Scoreboard">
      <p className="sb-context">{batting} · Match {scoreMeta.cycle} · Innings {scoreMeta.innings}</p>
      <div className="sb-main">
        <p className="sb-score" aria-label={`${batting} ${s.runs} for ${s.wickets}, ${s.overs} overs`}>
          <span className="sb-runs">{s.runs}/{s.wickets}</span>
          <span className="sb-overs">({s.overs} ov)</span>
        </p>
        <dl className="sb-stats">
          <div><dt>RR</dt><dd>{fixed(s.run_rate)}</dd></div>
          {chasing && <div><dt>Target</dt><dd>{s.target}</dd></div>}
          {chasing && <div><dt>Req</dt><dd>{fixed(s.required_rate)}</dd></div>}
        </dl>
      </div>
      {ended && (
        <p className="sb-end">
          {result ? `${result} ` : 'Match finished. '}The next match starts shortly.
        </p>
      )}
    </section>
  );
}

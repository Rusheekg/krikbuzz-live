import { battingTeamName } from './feed.js';

const fixed = n => (n == null ? '–' : n.toFixed(2));

export default function Scoreboard({ feed, match }) {
  const { scoreboard: s, scoreMeta, ended } = feed;
  const names = { [match.batting_team_id]: match.batting_team, [match.bowling_team_id]: match.bowling_team };
  const winner = ended?.winner === undefined ? null : ended.winner ? names[ended.winner] : 'Nobody';

  if (!s) return <p role="status" className="note">Loading scoreboard…</p>;
  const batting = battingTeamName(match, scoreMeta.cycle, scoreMeta.innings);
  const chasing = s.target != null;

  return (
    <section className="scoreboard" aria-label="Scoreboard">
      <p className="sb-context">Match {scoreMeta.cycle} · Innings {scoreMeta.innings}</p>
      <p className="sb-score" aria-label={`${batting} ${s.runs} for ${s.wickets}`}>
        <span className="sb-team">{batting}</span>
        <span className="sb-runs">{s.runs}/{s.wickets}</span>
        <span className="sb-overs">({s.overs} ov)</span>
      </p>
      <dl className="sb-stats">
        <div><dt>Run rate</dt><dd>{fixed(s.run_rate)}</dd></div>
        {chasing && <div><dt>Target</dt><dd>{s.target}</dd></div>}
        {chasing && <div><dt>Required rate</dt><dd>{fixed(s.required_rate)}</dd></div>}
      </dl>
      {ended && (
        <p className="sb-end" role="status">
          {winner == null
            ? 'Match finished. The next match starts shortly.'
            : `Match over: ${winner} ${ended.result}. The next match starts shortly.`}
        </p>
      )}
    </section>
  );
}

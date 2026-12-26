import BallChip from './BallChip.jsx';
import Ticker from './Ticker.jsx';
import { resultText } from './feed.js';
import { rate, resultFromScores, teamsInOrder } from './match.js';

const MOMENT_TEXT = { wicket: 'Wicket', four: 'Four', six: 'Six' };

function Moment({ moment }) {
  // Decorative: the polite announcer already speaks wickets and boundaries.
  return (
    <p key={moment.seq} className={`moment moment-${moment.kind}`} aria-hidden="true">
      <span className={`chip chip-${moment.kind}`}>{moment.kind === 'wicket' ? 'W' : moment.kind === 'six' ? '6' : '4'}</span>
      <strong>{MOMENT_TEXT[moment.kind]}</strong>
      <span className="moment-who">{moment.kind === 'wicket' ? `${moment.batter} is out` : moment.batter}</span>
    </p>
  );
}

function TeamRow({ team }) {
  const { score } = team;
  return (
    <li className={`team tone-${team.tone}${team.batting ? ' is-batting' : ''}`}>
      <span className="team-name">
        {team.name}
        {team.batting && <span className="team-flag">Batting</span>}
      </span>
      {score ? (
        <span className="team-score">
          {score.wickets == null ? (
            <span className="num team-runs">{score.runs}</span>
          ) : (
            <Ticker className="num team-runs" value={`${score.runs}/${score.wickets}`} />
          )}
          {score.overs != null && <span className="num team-overs"> ({score.overs}<span className="sr-only"> overs</span>)</span>}
        </span>
      ) : (
        <span className="team-yet">Yet to bat</span>
      )}
    </li>
  );
}

function Summary({ model, match, ended }) {
  if (model.ended) {
    const result = resultText(match, ended);
    return <p className="equation is-result">{result ?? resultFromScores(model.teams) ?? 'Match finished.'} The next match starts shortly.</p>;
  }
  if (model.chase) {
    const { need, ballsLeft, target, rrr } = model.chase;
    return (
      <div className="equation">
        <p className="equation-line">
          <strong>{model.batting.name} need <span className="num">{need}</span> run{need === 1 ? '' : 's'}</strong>
          {' '}from <span className="num">{ballsLeft}</span> ball{ballsLeft === 1 ? '' : 's'}
        </p>
        <dl className="stats">
          <div><dt>Target</dt><dd className="num">{target}</dd></div>
          <div><dt><abbr title="Required run rate">RRR</abbr></dt><dd className="num">{rate(rrr)}</dd></div>
          <div><dt><abbr title="Current run rate">CRR</abbr></dt><dd className="num">{rate(model.scoreboard.run_rate)}</dd></div>
        </dl>
      </div>
    );
  }
  return (
    <div className="equation">
      <dl className="stats">
        <div><dt><abbr title="Current run rate">CRR</abbr></dt><dd className="num">{rate(model.scoreboard.run_rate)}</dd></div>
        <div><dt>Overs</dt><dd className="num">{model.scoreboard.overs} of 20</dd></div>
      </dl>
    </div>
  );
}

function Players({ model, details }) {
  if (model.ended) return null;
  if (!model.batters) {
    return details === 'error'
      ? <p className="players-note">Batters and bowler will show with the next ball.</p>
      : <div className="players-skeleton" role="status"><span className="sr-only">Loading batters and bowler…</span></div>;
  }
  const b = model.bowler;
  return (
    <div className="players">
      <table className="mini">
        <thead><tr><th scope="col">Batter</th><th scope="col" className="num">R</th><th scope="col" className="num">B</th></tr></thead>
        <tbody>
          {model.batters.map(p => (
            <tr key={p.name} className={p.on_strike ? 'on-strike' : undefined}>
              <th scope="row">
                {p.name}
                {p.on_strike && <><span className="strike-mark" aria-hidden="true">*</span><span className="sr-only">, on strike</span></>}
              </th>
              <td className="num">{p.runs}</td>
              <td className="num">{p.balls}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {b && (
        <table className="mini">
          <thead><tr><th scope="col">Bowler</th><th scope="col" className="num">O</th><th scope="col" className="num">R</th><th scope="col" className="num">W</th></tr></thead>
          <tbody>
            <tr><th scope="row">{b.name}</th><td className="num">{b.overs}</td><td className="num">{b.runs}</td><td className="num">{b.wickets}</td></tr>
          </tbody>
        </table>
      )}
    </div>
  );
}

// The match at a glance: both teams in a fixed order, the chase equation, who is in
// and the last six balls. Calm by default; a wicket or boundary shows a short moment.
export default function MatchHero({ match, model, ended, details, moment }) {
  const teams = teamsInOrder(match);
  const title = <h1 id="match-title" className="hero-title">{teams[0].name} <span className="vs">v</span> {teams[1].name}</h1>;
  if (!model) {
    return (
      <section className="hero" aria-labelledby="match-title">
        <p className="eyebrow">Live match</p>
        {title}
        <div className="hero-skeleton" role="status"><span className="sr-only">Loading the scoreboard…</span></div>
      </section>
    );
  }
  return (
    <section className="hero" aria-labelledby="match-title">
      <div className="hero-top">
        {moment ? <Moment moment={moment} /> : (
          <p className="eyebrow">Match {model.cycle} · T20 · {model.ended ? 'Result' : `Innings ${model.innings}`}</p>
        )}
      </div>
      {title}
      <ul className="teams" aria-label="Innings scores">
        {model.teams.map(t => <TeamRow key={t.id} team={t} />)}
      </ul>
      <Summary model={model} match={match} ended={ended} />
      <Players model={model} details={details} />
      {!model.ended && (
        <div className="last-six">
          <p className="label" id="last-six-label">Last 6 balls</p>
          {model.lastSix.length ? (
            <ol className="chips-row" aria-labelledby="last-six-label">
              {model.lastSix.map(b => <li key={b.seq}><BallChip ball={b} fresh={moment?.seq === b.seq} /></li>)}
            </ol>
          ) : model.loadingBalls ? (
            <p className="players-note" role="status">Loading recent balls...</p>
          ) : <p className="players-note">No balls yet this innings.</p>}
        </div>
      )}
    </section>
  );
}

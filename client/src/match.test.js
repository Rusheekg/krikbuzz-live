import { describe, expect, it } from 'vitest';
import { emptyFeed, FEED_LIMIT } from './feed.js';
import { ballChip, battingTeamId, chaseOf, groupFeed, heroModel, legalFromOvers, momentOf, teamsInOrder } from './match.js';

const match = {
  id: 'demo', cycle: 3, innings: 2, batting_team_id: 'tigers', bowling_team_id: 'lions',
  batting_team: 'Tigers', bowling_team: 'Lions',
};
const ball = (seq, extra = {}) => ({
  seq, cycle: 3, innings: 2, over_no: 17, ball_in_over: 1, batter: 'A', bowler: 'B',
  batter_runs: 1, extra_type: null, extra_runs: 0, is_wicket: false, legal: true, ...extra,
});

describe('match helpers', () => {
  it('keeps the feed window at 60 balls', () => {
    expect(FEED_LIMIT).toBe(60);
  });

  it('orders teams the same way whoever bats, with Lions amber and Tigers coral', () => {
    const swapped = { ...match, batting_team_id: 'lions', bowling_team_id: 'tigers', batting_team: 'Lions', bowling_team: 'Tigers' };
    const expected = [{ id: 'lions', name: 'Lions', tone: 'amber' }, { id: 'tigers', name: 'Tigers', tone: 'coral' }];
    expect(teamsInOrder(match)).toEqual(expected);
    expect(teamsInOrder(swapped)).toEqual(expected);
  });

  it('works out the batting side across cycles and innings', () => {
    expect(battingTeamId(match, 3, 2)).toBe('tigers');
    expect(battingTeamId(match, 3, 1)).toBe('lions');
    expect(battingTeamId(match, 4, 1)).toBe('tigers');
  });

  it('computes runs needed, balls left and the asking rate', () => {
    expect(legalFromOvers('16.3')).toBe(99);
    expect(chaseOf({ runs: 142, overs: '16.3', target: 169, required_rate: 7.71 }))
      .toEqual({ target: 169, need: 27, ballsLeft: 21, rrr: 7.71 });
    expect(chaseOf({ runs: 10, overs: '1.0', target: null })).toBeNull();
    expect(chaseOf({ runs: 175, overs: '19.1', target: 169, required_rate: 0 }).need).toBe(0);
  });

  it('labels every ball kind, with wickets as their own marker', () => {
    expect(ballChip(ball(1, { is_wicket: true, batter_runs: 0 }))).toEqual({ kind: 'wicket', text: 'W', label: 'Wicket' });
    expect(ballChip(ball(1, { batter_runs: 4 }))).toMatchObject({ kind: 'four', text: '4', label: 'Four' });
    expect(ballChip(ball(1, { batter_runs: 6 }))).toMatchObject({ kind: 'six', text: '6', label: 'Six' });
    expect(ballChip(ball(1, { batter_runs: 0 }))).toMatchObject({ kind: 'dot', label: 'Dot ball' });
    expect(ballChip(ball(1, { batter_runs: 2 }))).toMatchObject({ kind: 'run', text: '2', label: '2 runs' });
    expect(ballChip(ball(1, { batter_runs: 0, extra_type: 'wide', extra_runs: 1, legal: false })))
      .toEqual({ kind: 'extra', text: 'wd', label: 'Wide, 1 run' });
    expect(ballChip(ball(1, { batter_runs: 0, extra_type: 'noball', extra_runs: 1, legal: false })))
      .toMatchObject({ kind: 'extra', text: 'nb' });
    expect(momentOf(ball(1, { is_wicket: true }))).toBe('wicket');
    expect(momentOf(ball(1, { batter_runs: 4 }))).toBe('four');
    expect(momentOf(ball(1))).toBeNull();
  });

  it('groups the feed newest first and only totals overs it holds from the first ball', () => {
    const groups = groupFeed([
      ball(1, { over_no: 16, ball_in_over: 5 }),
      ball(2, { over_no: 16, ball_in_over: 6, batter_runs: 4 }),
      ball(3, { over_no: 17, ball_in_over: 0, extra_type: 'wide', extra_runs: 1, batter_runs: 0, legal: false }),
      ball(4, { over_no: 17, ball_in_over: 1, is_wicket: true, batter_runs: 0 }),
    ]);
    expect(groups).toHaveLength(1);
    const [latest, earlier] = groups[0].overs;
    expect(latest).toMatchObject({ over_no: 17, runs: 1, wickets: 1, legal: 1, whole: true });
    expect(latest.balls.map(b => b.seq)).toEqual([4, 3]);
    expect(earlier).toMatchObject({ over_no: 16, runs: 5, whole: false });
  });

  it('builds the hero from the live score and the state snapshot', () => {
    const feed = {
      ...emptyFeed,
      balls: Array.from({ length: 8 }, (_, i) => ball(100 + i)), scoreSeq: 106,
      scoreboard: { runs: 142, wickets: 4, overs: '16.3', run_rate: 8.6, target: 169, required_rate: 7.71 },
      scoreMeta: { cycle: 3, innings: 2 },
    };
    const state = {
      status: 'live', cycle: 3, innings: 2, latest_seq: 106,
      batters: [{ name: 'Arin Vale', runs: 54, balls: 38, on_strike: true }],
      bowler: { name: 'Zev Alder', overs: '3.3', runs: 28, wickets: 2 },
      innings_scores: [
        { innings: 1, team_id: 'lions', runs: 168, wickets: 7, overs: '20.0' },
        { innings: 2, team_id: 'tigers', runs: 138, wickets: 4, overs: '16.2' },
      ],
    };
    const hero = heroModel(match, feed, state);
    expect(hero.teams.map(t => [t.name, t.batting, t.score.runs, t.score.wickets])).toEqual([
      ['Lions', false, 168, 7], ['Tigers', true, 142, 4], // the live score beats the older snapshot
    ]);
    expect(hero.chase).toEqual({ target: 169, need: 27, ballsLeft: 21, rrr: 7.71 });
    expect(hero.batters[0].name).toBe('Arin Vale');
    expect(hero.bowler.name).toBe('Zev Alder');
    expect(hero.lastSix.map(b => b.seq)).toEqual([102, 103, 104, 105, 106, 107]);

    const noState = heroModel(match, feed, null);
    expect(noState.teams[0].score).toEqual({ innings: 1, runs: 168, wickets: null, overs: null });
    expect(noState.batters).toBeNull();
    const otherCycle = heroModel(match, feed, { ...state, cycle: 2 });
    expect(otherCycle.bowler).toBeNull();
    expect(heroModel(match, { ...feed, ended: { cycle: 3 } }, state).chase).toBeNull();
    expect(heroModel(match, emptyFeed, state)).toBeNull();
  });

  it('keeps the last snapshot while behind, and drops it once expired', () => {
    const feed = {
      ...emptyFeed, balls: [ball(107)], scoreSeq: 107,
      scoreboard: { runs: 142, wickets: 4, overs: '16.3', run_rate: 8.6, target: 169, required_rate: 7.71 },
      scoreMeta: { cycle: 3, innings: 2 },
    };
    const state = {
      status: 'live', cycle: 3, innings: 2, latest_seq: 106, innings_scores: [],
      batters: [{ name: 'Arin Vale', runs: 54, balls: 38, on_strike: true }],
      bowler: { name: 'Zev Alder', overs: '3.3', runs: 28, wickets: 2 },
    };
    expect(heroModel(match, feed, state).batters).toHaveLength(1); // behind, not yet expired
    expect(heroModel(match, feed, state, true).batters).toBeNull(); // behind for 2s
    expect(heroModel(match, feed, state, true).bowler).toBeNull();
    expect(heroModel(match, feed, { ...state, latest_seq: 107 }, true).batters).toHaveLength(1);
    expect(heroModel(match, feed, { ...state, innings: 1 }).batters).toBeNull(); // no earlier snapshot for this innings
    expect(heroModel(match, feed, null).batters).toBeNull();
  });
});

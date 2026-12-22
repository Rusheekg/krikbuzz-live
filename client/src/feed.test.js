import { describe, expect, it } from 'vitest';
import {
  battingTeamName, emptyFeed, feedReducer, FEED_LIMIT, initialSince, scoreboardFromMatch,
} from './feed.js';

const match = {
  id: 'demo', status: 'live', cycle: 3, innings: 2, runs: 50, wickets: 2, legal_balls: 30, target: 151,
  latest_seq: 400, batting_team: 'Lions', bowling_team: 'Tigers',
};
const msg = (seq, extra = {}) => ({
  type: 'ball', seq, cycle: 3, innings: 2, over_no: 1, ball_in_over: 1, batter: 'A', bowler: 'B',
  batter_runs: 1, extra_type: null, extra_runs: 0, is_wicket: false, legal: true,
  scoreboard: { runs: seq, wickets: 0, overs: '0.1', run_rate: 1, target: 151, required_rate: 5 }, ...extra,
});

describe('feed', () => {
  it('starts about 30 balls back and never below zero', () => {
    expect(initialSince(400)).toBe(370);
    expect(initialSince(10)).toBe(0);
  });

  it('builds the scoreboard with required rate from the match row', () => {
    const s = scoreboardFromMatch(match);
    expect(s).toMatchObject({ runs: 50, overs: '5.0', target: 151 });
    expect(s.run_rate).toBeCloseTo(10);
    expect(s.required_rate).toBeCloseTo((101 * 6) / 90);
  });

  it('drops duplicates and older replayed scoreboards', () => {
    let s = feedReducer(emptyFeed, { type: 'init', match });
    expect(s.lastSeq).toBe(370);
    for (const seq of [371, 372, 372, 371]) s = feedReducer(s, { type: 'ball', message: msg(seq) });
    expect(s.balls.map(b => b.seq)).toEqual([371, 372]);
    expect(s.scoreboard.runs).toBe(50); // seq 371/372 are older than the match snapshot (400)
    s = feedReducer(s, { type: 'ball', message: msg(401) });
    expect(s.scoreboard.runs).toBe(401);
  });

  it('caps the feed and resets on a new cycle', () => {
    let s = feedReducer(emptyFeed, { type: 'init', match });
    for (let i = 1; i <= FEED_LIMIT + 5; i++) s = feedReducer(s, { type: 'ball', message: msg(370 + i) });
    expect(s.balls).toHaveLength(FEED_LIMIT);
    s = feedReducer(s, { type: 'match_end', message: { cycle: 3, winner: 'lions', result: 'won by 4 wickets' } });
    expect(s.ended.result).toBe('won by 4 wickets');
    s = feedReducer(s, { type: 'ball', message: msg(500, { cycle: 4, innings: 1 }) });
    expect(s.balls.map(b => b.seq)).toEqual([500]);
    expect(s.ended).toBeNull();
  });

  it('works out who bats in each cycle and innings', () => {
    expect(battingTeamName(match, 3, 2)).toBe('Lions');
    expect(battingTeamName(match, 3, 1)).toBe('Tigers');
    expect(battingTeamName(match, 4, 1)).toBe('Lions'); // chasers open the next match
    expect(battingTeamName(match, 4, 2)).toBe('Tigers');
  });
});

import { expect, it } from 'vitest';
import {
  bucketOf, inningsOver, isLegal, matchResult, oversString, pointsFor, requiredRate, runRate,
} from '../server/score.js';

it('counts only legal balls and formats six-ball overs', () => {
  const extras = [null, 'wide', 'bye', 'legbye', 'noball', null, null, null];
  expect(extras.map(isLegal)).toEqual([true, false, true, true, false, true, true, true]);
  expect(oversString(extras.filter(isLegal).length)).toBe('1.0');
  expect([0, 5, 76, 119, 120].map(oversString)).toEqual(['0.0', '0.5', '12.4', '19.5', '20.0']);
});

it('buckets all boundaries and scores every ordered pair', () => {
  expect([0, 5, 6, 10, 11, 36].map(bucketOf)).toEqual(['0-5', '0-5', '6-10', '6-10', '11+', '11+']);
  const buckets = ['0-5', '6-10', '11+'];
  expect(buckets.map(p => buckets.map(a => pointsFor(p, a)))).toEqual([
    [10, 3, 0], [3, 10, 3], [0, 3, 10],
  ]);
});

it('computes rates using legal balls and handles empty and completed innings', () => {
  expect(runRate(2, 0)).toBe(0);
  expect(runRate(101, 76)).toBeCloseTo(101 * 6 / 76);
  expect(requiredRate(null, 10, 12)).toBeNull();
  expect(requiredRate(151, 101, 90)).toBe(10);
  expect(requiredRate(151, 152, 119)).toBe(0);
  expect(requiredRate(151, 150, 120)).toBeNull();
});

it('ends innings at ten wickets, twenty overs or a successful chase', () => {
  const first = { innings: 1, runs: 150, wickets: 9, legal_balls: 119, target: null };
  expect(inningsOver(first)).toBe(false);
  expect(inningsOver({ ...first, wickets: 10 })).toBe(true);
  expect(inningsOver({ ...first, legal_balls: 120 })).toBe(true);
  expect(matchResult({ ...first, wickets: 10 })).toBeNull();

  const chase = { ...first, innings: 2, target: 151, batting_team_id: 'lions', bowling_team_id: 'tigers' };
  expect(matchResult(chase)).toBeNull();
  expect(inningsOver({ ...chase, runs: 151 })).toBe(true);
  expect(matchResult({ ...chase, runs: 151 })).toEqual({ winner: 'lions', result: 'won by 1 wicket' });
  expect(matchResult({ ...chase, wickets: 10 })).toEqual({ winner: null, result: 'tie' });
  expect(matchResult({ ...chase, runs: 148, legal_balls: 120 })).toEqual({
    winner: 'tigers', result: 'won by 2 runs',
  });
});

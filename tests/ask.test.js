import { beforeAll, expect, it, vi } from 'vitest';
import request from 'supertest';
import './testSchema.js';
import { pool } from '../server/db.js';
import { createApp } from '../server/app.js';
import { answerQuestion, matchIntent, PHRASE_DEADLINE_MS } from '../server/ask.js';

beforeAll(async () => {
  await pool.query(`
    UPDATE matches SET cycle=2, innings=2, runs=13, wickets=1, legal_balls=8,
      over_no=2, ball_in_over=2, target=125, non_striker_id='tigers-3' WHERE id='demo';
    INSERT INTO balls (match_id, cycle, seq, innings, over_no, batter_id,
      bowler_id, batter_runs, extra_runs, legal, is_wicket)
    SELECT 'demo',1,n,1,1,'tigers-2','lions-10',6,0,true,true FROM generate_series(1,6) n;
    INSERT INTO balls (match_id, cycle, seq, innings, over_no, batter_id,
      bowler_id, batter_runs, extra_runs, legal, is_wicket)
    VALUES ('demo',2,7,1,1,'lions-1','tigers-8',6,0,true,false),
           ('demo',2,8,1,1,'lions-1','tigers-8',6,0,true,false),
           ('demo',2,9,2,1,'tigers-1','lions-8',4,0,true,false),
           ('demo',2,10,2,1,'tigers-1','lions-8',0,1,false,false),
           ('demo',2,11,2,1,'tigers-1','lions-8',1,0,true,false),
           ('demo',2,12,2,1,'tigers-2','lions-8',0,0,true,true),
           ('demo',2,13,2,1,'tigers-3','lions-8',1,0,true,false),
           ('demo',2,14,2,1,'tigers-3','lions-8',0,0,true,false),
           ('demo',2,15,2,1,'tigers-3','lions-8',0,0,true,false),
           ('demo',2,16,2,2,'tigers-1','lions-9',6,0,true,false),
           ('demo',2,17,2,2,'tigers-1','lions-9',0,0,true,false);
    INSERT INTO predictions (match_id, cycle, user_id, innings, over_no, points)
    SELECT 'demo',1,id,1,1,10 FROM users WHERE role='admin';
    INSERT INTO predictions (match_id, cycle, user_id, innings, over_no, points)
    SELECT 'demo',2,id,1,1,3 FROM users WHERE role='fan';`);
});

it.each([
  ['top_scorer', 'who is the top scorer?', 'Zev Alder is the top scorer with 12 runs.'],
  ['top_wicket_taker', 'Who has taken the most wickets?', 'Rune Frost is the top wicket taker with 1 wicket.'],
  ['current_score', "What's the score?", 'The current score is 13/1.'],
  ['run_rate', 'What is the current run rate?', 'The run rate is 9.75.'],
  ['overs_bowled', 'How many overs have been bowled?', '1.2 overs have been bowled.'],
  ['required_run_rate', 'Required run rate?', 'The required run rate is 6.00.'],
  ['last_over_runs', 'How many runs were scored in the last over?', 'The last over yielded 7 runs.'],
  ['leaderboard_leader', 'Who leads the leaderboard?', 'Demo Fan leads the leaderboard with 3 points.'],
  ['who_is_batting', "Who's batting now?", 'Arin Vale and Savi Quill are batting.'],
])('answers %s from this cycle with the provider disabled', async (intent, question, answer) => {
  expect(matchIntent(intent)).toBe(intent);
  expect(matchIntent(question)).toBe(intent);
  await request(createApp()).post('/api/matches/demo/ask').send({ question })
    .expect(200, { grounded: true, answer });
});

it('does not pass questions, unsupported requests or invented facts through to the user', async () => {
  const llm = vi.fn().mockResolvedValueOnce({ text: 'Zev Alder leads with 12 runs.' })
    .mockResolvedValueOnce({ text: 'Zev Alder leads with 13 runs.' })
    .mockResolvedValueOnce({ text: 'Zev Alder leads with 12 runs for Tigers.' });
  for (const question of ['Who will win?', 'Predict the current score tomorrow', 'Who is batting and why?']) {
    expect(await answerQuestion('demo', question, llm)).toEqual({
      grounded: false, answer: "I can't answer that from the match data.",
    });
  }
  expect(llm).not.toHaveBeenCalled();
  const ask = () => answerQuestion('demo', 'who is the top scorer?', llm);
  expect((await ask()).answer).toBe('Zev Alder leads with 12 runs.');
  expect(llm.mock.calls[0][2]).toBe('Zev Alder is the top scorer with 12 runs.');
  for (let i = 0; i < 2; i++) expect((await ask()).answer).toBe('Zev Alder is the top scorer with 12 runs.');
});

it('returns the SQL answer when phrasing takes longer than 1500 ms', async () => {
  expect(PHRASE_DEADLINE_MS).toBe(1500);
  const template = 'Zev Alder is the top scorer with 12 runs.';
  const after = (ms, text) => vi.fn(() => new Promise(resolve => setTimeout(resolve, ms, { text })));
  const slow = after(1800, 'Zev Alder leads with 12 runs.');
  const started = Date.now();
  expect(await answerQuestion('demo', 'top_scorer', slow)).toEqual({ answer: template, grounded: true });
  const took = Date.now() - started;
  expect(slow).toHaveBeenCalledOnce();
  expect(took).toBeGreaterThanOrEqual(1400);
  expect(took).toBeLessThan(1800);
  const quick = after(20, 'Zev Alder leads with 12 runs.');
  expect(await answerQuestion('demo', 'top_scorer', quick)).toEqual({ answer: 'Zev Alder leads with 12 runs.', grounded: true });
  const failing = vi.fn().mockRejectedValue(new Error('provider down'));
  expect(await answerQuestion('demo', 'top_scorer', failing)).toEqual({ answer: template, grounded: true });
});

it('handles a fresh cycle without borrowing previous leaders, overs or target', async () => {
  await pool.query("UPDATE matches SET cycle=3, innings=1, target=NULL WHERE id='demo'");
  for (const [question, answer] of [
    ['top_scorer', 'No deliveries yet.'], ['top_wicket_taker', 'No wickets yet.'],
    ['last_over_runs', 'No over has finished yet.'], ['leaderboard_leader', 'The leaderboard is empty.'],
    ['required_run_rate', 'There is no active chase.'],
  ]) expect(await answerQuestion('demo', question)).toEqual({ answer, grounded: true });
});

it.each([
  ['top_scorer', ['Who has scored the most run?', 'who scored the most runs', 'Who has the most run?',
    'who has got the most runs', 'who made the most runs', 'top run scorer', 'Who is the top runs scorer?',
    'who is the leading run scorer', 'highest scorer']],
  ['top_wicket_taker', ['Who has taken the most wicket?', 'who took the most wickets', 'who has most wicket',
    'who has got the most wickets', 'top wickets taker', 'leading wicket taker']],
  ['run_rate', ['current runs rate']],
  ['overs_bowled', ['how many over bowled', 'how many over has been bowled', 'over bowled']],
  ['required_run_rate', ['required runs rate']],
  ['last_over_runs', ['how many run in the last over', 'run scored in last over', 'last over run']],
  ['who_is_batting', ['who is the current batter', 'who is the current batsman', 'current batsmen']],
])('matches common wordings of %s', (intent, questions) => {
  for (const question of questions) expect(matchIntent(question), question).toBe(intent);
});

it.each([
  "What's the weather?", 'Will it rain today?', 'Who will win?', 'Who will score the most run?',
  'Who will take the most wickets?', 'Who is going to be the top scorer?', 'How many runs in the next over?',
  'Who has the most run outs?', 'Who has scored the most sixes?', 'Who has the least runs?',
  'Who scored the most runs in the last over?', 'Who has the most wickets in IPL history?',
  'Who is the top scorer and will they make a century?', 'run', 'wicket',
])('still refuses %s', question => {
  expect(matchIntent(question)).toBeUndefined();
});

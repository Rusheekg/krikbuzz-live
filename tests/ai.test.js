import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import './testSchema.js';
import { pool } from '../server/db.js';
import { createLLM } from '../server/ai.js';
import { createCommentaryQueue, template } from '../server/commentary.js';
import { isAbusive } from '../server/moderation.js';

const env = {
  LLM_PROVIDER: 'google', LLM_API_KEY: 'dummy', LLM_MODEL: 'gemma-4-26b-a4b-it',
  LLM_DAILY_BUDGET_REQUESTS: '1000', LLM_TIMEOUT_MS: '1000',
};
const ball = {
  match_id: 'demo', seq: 2, batter: 'Arin Vale', bowler: 'Rune Frost', batter_runs: 4,
  extra_type: null, extra_runs: 0, is_wicket: false,
};
const good = 'Arin Vale scores 4 runs off Rune Frost!';
function response(text = good) {
  return Response.json({ candidates: [{ finishReason: 'STOP', content: {
    parts: [{ text: 'private', thought: true }, { text }],
  } }] });
}

beforeEach(async () => {
  await pool.query('DELETE FROM ai_usage');
});
afterEach(() => vi.restoreAllMocks());

it('uses Gemini with the key only in the header, no reasoning and a short output cap', async () => {
  const request = vi.fn(() => response());
  const llm = createLLM(env, request);
  expect(await llm('commentary', 'Write a line', 'fact')).toBe(good);
  const [url, options] = request.mock.calls[0];
  expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemma-4-26b-a4b-it:generateContent');
  expect(options.headers['x-goog-api-key']).toBe('dummy');
  expect(JSON.parse(options.body).generationConfig).toEqual({
    maxOutputTokens: 64, thinkingConfig: { thinkingLevel: 'minimal', includeThoughts: false },
  });
  expect(await createLLM({ ...env, LLM_PROVIDER: 'gemini' }, () => response('<think>test</think>'))('ask')).toBeNull();
  expect(await createLLM({ ...env, LLM_PROVIDER: 'none' }, request)('ask')).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
});

it('atomically reserves the last commentary slot and protects the final 500 requests', async () => {
  const request = vi.fn(() => response());
  const llm = createLLM({ ...env, LLM_DAILY_BUDGET_REQUESTS: '501' }, request);
  await Promise.all([llm('commentary'), llm('commentary')]);
  expect(request).toHaveBeenCalledTimes(1);
  await llm('ask');
  await llm('moderation');
  expect(request).toHaveBeenCalledTimes(3);
  await pool.query('UPDATE ai_usage SET llm_calls=500');
  await Promise.all([llm('ask'), llm('moderation')]);
  expect(await llm('ask')).toBeNull();
  expect(request).toHaveBeenCalledTimes(4);
  expect((await pool.query('SELECT llm_calls FROM ai_usage')).rows).toEqual([{ llm_calls: 501 }]);
});

it('limits commentary to 20 starts per rolling minute without limiting Ask', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
  const request = vi.fn(() => response());
  const llm = createLLM(env, request);
  await Promise.all(Array.from({ length: 25 }, () => llm('commentary')));
  now.mockReturnValue(60999);
  expect(await llm('commentary')).toBeNull();
  expect(request).toHaveBeenCalledTimes(20);
  expect(await llm('ask')).toBe(good);
  now.mockReturnValue(61000);
  expect(await llm('commentary')).toBe(good);
});

it.each([429, 503])('pauses all calls for 60 seconds after %i', async status => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
  const request = vi.fn(() => response()).mockResolvedValueOnce(new Response(null, { status }));
  const llm = createLLM(env, request);
  expect(await llm('commentary')).toBeNull();
  now.mockReturnValue(60999);
  expect(await llm('ask')).toBeNull();
  expect(await llm('moderation')).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
  now.mockReturnValue(61000);
  expect(await llm('ask')).toBe(good);
});

it('writes a template when the configured timeout aborts a stalled request', async () => {
  const request = vi.fn((url, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason));
  }));
  const llm = createLLM({ ...env, LLM_TIMEOUT_MS: '10' }, request);
  const write = vi.fn(async () => {});
  createCommentaryQueue({ llm, connected: () => true, write })(ball);
  await vi.waitFor(() => expect(write).toHaveBeenCalledWith(ball, template(ball), 'template'));
  expect(request.mock.calls[0][1].signal.aborted).toBe(true);
});

it('varies deterministic lines for a boundary, wicket and wide', () => {
  expect(template({ ...ball, seq: 3 })).toMatch(/boundary.*4 runs/);
  expect(template({ ...ball, seq: 3 })).not.toEqual(template(ball));
  expect(template({ ...ball, is_wicket: true, batter_runs: 0 })).toMatch(/Wicket for Rune Frost/);
  expect(template({ ...ball, extra_type: 'wide', extra_runs: 1, batter_runs: 0 })).toMatch(/wide.*1 extra run/);
});

it.each([good, 'Rune Frost scores 4 runs off Arin Vale!', 'Arin Vale scores 42 runs off Rune Frost!', good + ' With Milo Crest.',
  good + ' and remy.', good + ' Plus ten.', 'Arin Vale scores 4.5 runs off Rune Frost!'])(
  'only publishes grounded commentary for %s', async line => {
    const write = vi.fn(async () => {});
    createCommentaryQueue({ connected: () => true, llm: async () => line, write })(ball);
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(write).toHaveBeenCalledWith(ball, line === good ? good : template(ball),
      line === good ? 'llm' : 'template');
  });

it('runs two workers, holds 200, falls back on overflow and rechecks the room', async () => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const llm = vi.fn(() => pending);
  let connected = true;
  const write = vi.fn(async () => {});
  const enqueue = createCommentaryQueue({ connected: () => connected, llm, write });
  for (let seq = 1; seq <= 203; seq++) enqueue({ ...ball, seq });
  expect(llm).toHaveBeenCalledTimes(2);
  expect(write).toHaveBeenCalledTimes(1);
  expect(write.mock.calls[0]).toMatchObject([{ seq: 203 }, expect.any(String), 'template']);
  connected = false;
  enqueue({ ...ball, seq: 204 });
  release(good);
  await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(204));
  expect(new Set(write.mock.calls.map(([b]) => b.seq)).size).toBe(204);
  expect(llm).toHaveBeenCalledTimes(2);
});

it('checks whole words first, respects classification and falls back on errors or malformed labels', async () => {
  const request = vi.fn().mockResolvedValueOnce(response('ABUSE')).mockResolvedValueOnce(response('SAFE'))
    .mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(response('perhaps ABUSE'));
  const llm = createLLM(env, request);
  expect(await isAbusive('You idiot!', llm)).toBe(true);
  expect(request).not.toHaveBeenCalled();
  expect(await isAbusive('I will hurt you', llm)).toBe(true);
  expect(await isAbusive('Classy shot!', llm)).toBe(false);
  expect(await isAbusive('Great game!', llm)).toBe(false);
  expect(await isAbusive('That was close', llm)).toBe(false);
});

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import './testSchema.js';
import { pool } from '../server/db.js';
import { nextDelivery } from '../server/sim.js';
import { createLLM } from '../server/ai.js';
import { createCommentaryQueue, createFallbackLog, template } from '../server/commentary.js';
import { answerQuestion } from '../server/ask.js';
import { isAbusive } from '../server/moderation.js';

const env = {
  LLM_PROVIDER: 'google', LLM_API_KEY: 'dummy', LLM_MODEL: 'gemma-4-26b-a4b-it',
  LLM_SECONDARY_MODEL: 'gemini-3.5-flash-lite', LLM_RPM: '20', LLM_SECONDARY_RPM: '10',
  LLM_SECONDARY_DAILY_BUDGET: '1000', LLM_SECONDARY_RESERVED: '500',
  LLM_DAILY_BUDGET_REQUESTS: '1000', LLM_TIMEOUT_MS: '1000',
};
const ball = {
  get created_at() { return new Date(Date.now()); },
  cycle: 1, innings: 1, batter_id: 'tigers-1', score_after: 4,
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
  expect(await llm('commentary', 'Write a line', 'fact')).toEqual({ text: good, model: env.LLM_MODEL });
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

const fallback = { fallback: true };
const unavailable = status => new Response(null, { status });
const usage = async () => Object.fromEntries((await pool.query(`
  SELECT model, llm_calls FROM ai_usage WHERE day=(now() AT TIME ZONE 'UTC')::date`))
  .rows.map(row => [row.model, row.llm_calls]));

function comment(llm, delivery = { ...ball }, connected = () => true) {
  return new Promise(resolve => {
    createCommentaryQueue({ llm, connected, write: async (_, ...line) => resolve(line) })(delivery);
  });
}

it('retries a Gemma 503 once with jitter and charges both attempts to Gemma', async () => {
  const delay = vi.fn();
  const request = vi.fn(() => response()).mockResolvedValueOnce(unavailable(503));
  const llm = createLLM({ ...env, LLM_DAILY_BUDGET_REQUESTS: '2' }, request, delay);
  expect(await comment(llm)).toEqual([good, 'llm', env.LLM_MODEL]);
  expect(delay).toHaveBeenCalledTimes(1);
  expect(delay.mock.calls[0][0]).toBeGreaterThanOrEqual(300);
  expect(delay.mock.calls[0][0]).toBeLessThanOrEqual(800);
  expect(await llm('commentary')).toBeNull();
  expect(request).toHaveBeenCalledTimes(2);
  expect(await usage()).toEqual({ [env.LLM_MODEL]: 2 });
});

it('does not retry beyond the primary daily cap or accept an ungrounded fallback', async () => {
  const request = vi.fn(() => response('Arin Vale scores 6 runs off Rune Frost!'))
    .mockResolvedValueOnce(unavailable(503));
  const llm = createLLM({ ...env, LLM_DAILY_BUDGET_REQUESTS: '1' }, request, async () => {});
  expect(await comment(llm)).toEqual([template(ball), 'template']);
  expect(request).toHaveBeenCalledTimes(2);
  expect(await usage()).toEqual({ [env.LLM_MODEL]: 1, [env.LLM_SECONDARY_MODEL]: 1 });
});

it('tries Flash-Lite just once after two 503s and counts each model independently', async () => {
  const request = vi.fn(() => unavailable(503));
  const llm = createLLM(env, request, async () => {});
  expect(await comment(llm)).toEqual([template(ball), 'template']);
  expect(request).toHaveBeenCalledTimes(3);
  expect(await usage()).toEqual({ [env.LLM_MODEL]: 2, [env.LLM_SECONDARY_MODEL]: 1 });
});

it('protects the Flash-Lite reserve under concurrent commentary and caps Ask and moderation together', async () => {
  const request = vi.fn(() => response());
  const llm = createLLM({ ...env, LLM_SECONDARY_DAILY_BUDGET: '3', LLM_SECONDARY_RESERVED: '2' }, request);
  const run = () => llm('commentary', '', '', fallback);
  await Promise.all([run(), run()]);
  expect(await run()).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
  await Promise.all([llm('ask'), llm('moderation'), llm('ask')]);
  expect(request).toHaveBeenCalledTimes(3);
  expect(request.mock.calls.every(([url]) => url.includes(env.LLM_SECONDARY_MODEL))).toBe(true);
  expect(await usage()).toEqual({ [env.LLM_SECONDARY_MODEL]: 3 });
});

it('limits both rolling minutes including retries and rounds secondary commentary down to half', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
  const request = vi.fn(() => response()).mockResolvedValueOnce(unavailable(503));
  const llm = createLLM({ ...env, LLM_RPM: '2', LLM_SECONDARY_RPM: '3' }, request, async () => {});
  await llm('commentary');
  await Promise.all([1, 2, 3].map(() => llm('commentary', '', '', fallback)));
  expect(request).toHaveBeenCalledTimes(3);
  await Promise.all([llm('ask'), llm('moderation'), llm('ask')]);
  now.mockReturnValue(60999);
  expect(await llm('commentary')).toBeNull();
  expect(await llm('ask')).toBeNull();
  expect(await usage()).toEqual({ [env.LLM_MODEL]: 2, [env.LLM_SECONDARY_MODEL]: 3 });
  now.mockReturnValue(61000);
  expect((await llm('commentary')).text).toBe(good);
  expect((await llm('ask')).text).toBe(good);
});

it('opens after five consecutive failures, allows only one trial and recovers', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
  const request = vi.fn(() => unavailable(500));
  const llm = createLLM(env, request);
  for (let i = 0; i < 4; i++) await llm('commentary');
  request.mockResolvedValueOnce(response());
  expect((await llm('commentary')).text).toBe(good);
  for (let i = 0; i < 5; i++) await llm('commentary');
  now.mockReturnValue(30999);
  request.mockImplementation(() => response());
  expect(await comment(llm)).toEqual([good, 'llm', env.LLM_SECONDARY_MODEL]);
  expect(request).toHaveBeenCalledTimes(11);
  now.mockReturnValue(31000);
  let release;
  request.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  const trial = llm('commentary');
  await vi.waitFor(() => expect(release).toBeDefined());
  expect(await llm('commentary')).toBeNull();
  release(unavailable(503));
  expect(await trial).toBeNull();
  now.mockReturnValue(60999);
  expect(await llm('commentary')).toBeNull();
  now.mockReturnValue(61000);
  expect((await llm('commentary')).text).toBe(good);
  expect((await llm('commentary')).text).toBe(good);
  expect(request).toHaveBeenCalledTimes(14);
});

it.each([['3', 3000], [new Date(5000).toUTCString(), 4000], [null, 60000]])(
  'pauses only the rate-limited model on 429 with Retry-After %s', async (header, wait) => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
    const request = vi.fn(() => response()).mockResolvedValueOnce(new Response(null, {
      status: 429, headers: header ? { 'Retry-After': header } : {},
    }));
    const llm = createLLM(env, request);
    expect(await llm('ask')).toBeNull();
    now.mockReturnValue(999 + wait);
    expect(await llm('moderation')).toBeNull();
    expect((await llm('commentary')).text).toBe(good);
    now.mockReturnValue(1000 + wait);
    expect((await llm('ask')).text).toBe(good);
  });

it.each([
  ['wicket', { batter_runs: 0, is_wicket: true }, true],
  ['four', { batter_runs: 4 }, true],
  ['six', { batter_runs: 6 }, true],
  ['completed over', { batter_runs: 0, ball_in_over: 6 }, false],
  ['six ending an over', { batter_runs: 6, ball_in_over: 6 }, true],
  ['dot', { batter_runs: 0 }, false],
  ['single', { batter_runs: 1 }, false],
  ['two', { batter_runs: 2 }, false],
  ['three', { batter_runs: 3 }, false],
  ['wide', { batter_runs: 0, extra_type: 'wide', extra_runs: 1 }, false],
  ['no ball', { batter_runs: 0, extra_type: 'noball', extra_runs: 1 }, false],
])('uses Flash-Lite selectively on a %s', async (_, fields, highlight) => {
  const delivery = { ...ball, ...fields };
  const request = vi.fn((_, { body }) => response(JSON.parse(JSON.parse(body).contents[0].parts[0].text)))
    .mockResolvedValueOnce(unavailable(500));
  const result = await comment(createLLM(env, request), delivery);
  expect(result).toEqual(highlight
    ? [expect.any(String), 'llm', env.LLM_SECONDARY_MODEL] : [template(delivery), 'template']);
  expect(request.mock.calls[0][0]).toContain(env.LLM_MODEL);
  expect(request).toHaveBeenCalledTimes(highlight ? 2 : 1);
});

it.each(['failure', 'timeout', 'breaker', 'rpm', 'invalid output'])(
  'after Gemma %s only the highlight spends Flash-Lite budget', async reason => {
    const request = vi.fn(() => unavailable(500));
    const llm = createLLM({ ...env, LLM_RPM: reason === 'rpm' ? '1' : '20' }, request);
    const warmup = reason === 'breaker' ? 5 : reason === 'rpm' ? 1 : 0;
    for (let i = 0; i < warmup; i++) await llm('commentary');
    request.mockClear();
    request.mockImplementation(url => {
      if (url.includes(env.LLM_SECONDARY_MODEL)) return response();
      if (reason === 'timeout') throw new DOMException('timeout', 'TimeoutError');
      if (reason === 'invalid output') return response('Arin Vale scores 9 runs off Rune Frost!');
      return unavailable(500);
    });
    const ordinary = { ...ball, batter_runs: 1, ball_in_over: 6 };
    expect(await comment(llm, ordinary)).toEqual([template(ordinary), 'template']);
    const models = () => request.mock.calls.map(([url]) => url.split('/models/')[1].split(':')[0]);
    expect(models()).toEqual(warmup ? [] : [env.LLM_MODEL]);
    expect(await comment(llm)).toEqual([good, 'llm', env.LLM_SECONDARY_MODEL]);
    expect(models()).toEqual(warmup ? [env.LLM_SECONDARY_MODEL]
      : [env.LLM_MODEL, env.LLM_MODEL, env.LLM_SECONDARY_MODEL]);
  });

it('detects crossing 50 and 100 only on the right ball for the batter and innings', async () => {
  await pool.query(`
    INSERT INTO balls (match_id, cycle, innings, batter_id, seq, batter_runs, extra_runs)
    VALUES ('demo',1,1,'tigers-1',1,49,1), ('demo',1,1,'tigers-1',2,2,0),
           ('demo',1,1,'tigers-1',3,48,0), ('demo',1,1,'tigers-1',4,1,0),
           ('demo',1,2,'tigers-1',5,2,0), ('demo',1,1,'tigers-2',6,2,0)`);
  const request = vi.fn((url, { body }) => url.includes(env.LLM_MODEL) ? unavailable(500)
    : response(JSON.parse(JSON.parse(body).contents[0].parts[0].text)));
  const llm = createLLM(env, request);
  for (const [seq, batter_runs, source] of [[2, 2, 'llm'], [4, 1, 'llm'], [7, 1, 'template']]) {
    expect((await comment(llm, { ...ball, score_after: 123, seq, batter_runs, ball_in_over: 6 }))[1]).toBe(source);
  }
  expect(await usage()).toEqual({ [env.LLM_MODEL]: 3, [env.LLM_SECONDARY_MODEL]: 2 });
});

it.each(['stale', 'disconnected'])('rechecks a %s job before retry and fallback', async reason => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
  let connected = true;
  const delivery = { ...ball };
  const request = vi.fn(() => unavailable(503));
  const llm = createLLM(env, request, async () => {
    if (reason === 'stale') now.mockReturnValue(11000);
    else connected = false;
  });
  expect(await comment(llm, delivery, () => connected)).toEqual([template(ball), 'template']);
  expect(await comment(llm, delivery, () => connected)).toEqual([template(ball), 'template']);
  expect(request).toHaveBeenCalledTimes(1);
  expect(await usage()).toEqual({ [env.LLM_MODEL]: 1 });
});

it('sets the moderation deadline to 2000ms and uses the blocklist or SQL answer on timeout', async () => {
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => AbortSignal.abort());
  const request = vi.fn((url, { signal }) => signal.throwIfAborted());
  const llm = createLLM(env, request);
  expect(await isAbusive('Great game!', llm)).toBe(false);
  expect((await answerQuestion('demo', 'current score', llm)).answer).toBe('The current score is 0/0.');
  expect(timeout.mock.calls).toEqual([[2000], [1000]]);
  for (const [url, { body }] of request.mock.calls) {
    expect(url).toContain(env.LLM_SECONDARY_MODEL);
    expect(JSON.parse(body).generationConfig.thinkingConfig).toEqual({
      thinkingLevel: 'minimal', includeThoughts: false,
    });
  }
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
  expect(await usage()).toEqual({ [env.LLM_MODEL]: 1, [env.LLM_SECONDARY_MODEL]: 1 });
});

it.each([
  ['dot', {}, /dot|no run|no change/i],
  ['single', { batter_runs: 1 }, /1 run\b/],
  ...[2, 3, 4, 6].map(n => [String(n), { batter_runs: n }, new RegExp(n + ' runs')]),
  ['wicket', { is_wicket: true }, /dismisses|out|wicket|gone|strikes/i],
  ['wide', { extra_type: 'wide', extra_runs: 1 }, /wide/],
  ['no ball', { extra_type: 'noball', extra_runs: 1 }, /no ball/],
])('rotates five deterministic %s lines without consecutive repeats', (_, fields, outcome) => {
  const delivery = { ...ball, batter_runs: 0, ...fields };
  const lines = Array.from({ length: 10 }, (_, i) => template({ ...delivery, seq: i + 1 }));
  expect(new Set(lines.slice(0, 5)).size).toBe(5);
  for (const [index, line] of lines.entries()) {
    expect(line).toBe(template({ ...delivery, seq: index + 1 }));
    expect(line).not.toBe(lines[index - 1]);
    expect(line).toMatch(outcome);
    expect(line).not.toMatch(/to the total|in one ball/);
    expect(line).toContain(ball.bowler);
    expect(line).toContain(delivery.extra_type ? '1 extra run' : ball.batter);
  }
});

it.each([good, 'Rune Frost scores 4 runs off Arin Vale!', 'Arin Vale scores 42 runs off Rune Frost!', good + ' With Milo Crest.',
  good + ' and remy.', good + ' Plus ten.', 'Arin Vale scores 4.5 runs off Rune Frost!'])(
  'only publishes grounded commentary for %s', async line => {
    const write = vi.fn(async () => {});
    createCommentaryQueue({ connected: () => true, llm: async () => ({ text: line, model: env.LLM_MODEL }), write })(ball);
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(write.mock.calls[0]).toEqual(line === good
      ? [ball, good, 'llm', env.LLM_MODEL] : [ball, template(ball), 'template']);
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
  release({ text: good, model: env.LLM_MODEL });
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

it('counts suppressed fallback events without logging ball data or provider bodies', async () => {
  const log = vi.fn();
  const onMiss = createFallbackLog(log);
  const request = vi.fn(() => response('untrusted content')).mockResolvedValueOnce(unavailable(503))
    .mockResolvedValueOnce(unavailable(429));
  const llm = createLLM(env, request, async () => {});
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  try {
    const run = () => new Promise(resolve => {
      createCommentaryQueue({ llm, onMiss, connected: () => true, write: async () => resolve() })(ball);
    });
    await run();
    await run();
    expect(log).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(60000);
    expect(log).toHaveBeenLastCalledWith('Commentary fallback counts', {
      [env.LLM_MODEL + '/503']: 1, [env.LLM_MODEL + '/429']: 2,
      [env.LLM_SECONDARY_MODEL + '/validation']: 2,
    });
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/Arin|Rune|dummy|untrusted|Rephrase/);
  } finally {
    vi.useRealTimers();
  }
});

it.each([['LLM_RPM', 'rpm'], ['LLM_DAILY_BUDGET_REQUESTS', 'budget']])(
  'protects key deliveries when ordinary balls hit the %s threshold', async (key, reason) => {
    const onMiss = vi.fn();
    const llm = createLLM({ ...env, [key]: '4' }, () => response());
    for (let i = 0; i < 4; i++) await llm('commentary', '', '', { priority: false, onMiss });
    expect(onMiss).toHaveBeenCalledWith(env.LLM_MODEL, reason);
    expect(await comment(llm)).toEqual([good, 'llm', env.LLM_MODEL]);
    expect(await usage()).toEqual({ [env.LLM_MODEL]: 4 });
  });

it('rejects a missing wicket and reports skipped, timeout and validation separately', async () => {
  const onMiss = vi.fn();
  const request = vi.fn(() => response('Rune Frost and Arin Vale.'))
    .mockRejectedValueOnce(new DOMException('private', 'TimeoutError'));
  const llm = createLLM(env, request);
  const run = connected => new Promise(resolve => {
    createCommentaryQueue({ llm, onMiss, connected: () => connected, write: async (_, t, s) => resolve(s) })(
      { ...ball, batter_runs: 0, is_wicket: true });
  });
  expect(await run(false)).toBe('template');
  expect(await run(true)).toBe('template');
  expect(onMiss.mock.calls).toEqual([[env.LLM_MODEL, 'skipped'], [env.LLM_MODEL, 'timeout'],
    [env.LLM_SECONDARY_MODEL, 'validation']]);
});

it('leaves time for the secondary after a slow 503', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(0);
  const timeout = vi.spyOn(AbortSignal, 'timeout');
  const request = vi.fn(() => response()).mockImplementationOnce(() => {
    now.mockReturnValue(3900);
    return unavailable(503);
  });
  const llm = createLLM({ ...env, LLM_TIMEOUT_MS: '4000' }, request, async () => now.mockReturnValue(4500));
  expect(await comment(llm)).toEqual([good, 'llm', env.LLM_MODEL]);
  expect(timeout.mock.calls).toEqual([[4000], [2750]]);
});

it('keeps every wicket and boundary in a 40-ball healthy replay at three-second intervals', async () => {
  const now = vi.spyOn(Date, 'now');
  const request = vi.fn((_, { body }) => {
    const fact = JSON.parse(JSON.parse(body).contents[0].parts[0].text);
    return response(fact.replace(' hits ', ' scores ').replace(' dismisses ', ' removes '));
  });
  const llm = createLLM({ ...env, LLM_RPM: '24', LLM_SECONDARY_RPM: '8' }, request);
  let highlights = 0;
  let written = 0;
  let legal = 0;
  for (let seq = 1; seq <= 40; seq++) {
    now.mockReturnValue(seq * 3000);
    const delivery = nextDelivery({ cycle: 1, next_seq: seq });
    if (delivery.legal) legal++;
    const [, source] = await comment(llm, {
      ...ball, ...delivery, seq, ball_in_over: (legal - 1) % 6 + 1,
    });
    if (source === 'llm') written++;
    if (delivery.is_wicket || [4, 6].includes(delivery.batter_runs)) {
      highlights++;
      expect(source).toBe('llm');
    }
  }
  expect(highlights).toBe(9);
  expect(written).toBeGreaterThanOrEqual(36);
});

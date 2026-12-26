import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import './testSchema.js';
import { pool } from '../server/db.js';
import { nextDelivery } from '../server/sim.js';
import { createLLM } from '../server/ai.js';
import { createCommentaryQueue, createCommentaryLog, template } from '../server/commentary.js';
import { answerQuestion } from '../server/ask.js';
import { isAbusive } from '../server/moderation.js';

const env = {
  LLM_PROVIDER: 'google', LLM_API_KEY: 'dummy', LLM_MODEL: 'gemma-4-26b-a4b-it',
  LLM_SECONDARY_MODEL: 'gemini-3.5-flash-lite', LLM_RPM: '20', LLM_SECONDARY_RPM: '10',
  LLM_SECONDARY_DAILY_BUDGET: '450', LLM_SECONDARY_RESERVED: '100',
  LLM_SECONDARY_COMMENTARY_RPM: '12',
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

const backup = 'gemma-4-31b-it';
const fallback = { route: 'flash' };
const unavailable = status => new Response(null, { status });
const usage = async () => Object.fromEntries((await pool.query(`
  SELECT model, llm_calls FROM ai_usage WHERE day=(now() AT TIME ZONE 'UTC')::date`))
  .rows.map(row => [row.model, row.llm_calls]));

function comment(llm, delivery = { ...ball }, connected = () => true, onResult) {
  return new Promise(resolve => {
    createCommentaryQueue({ llm, connected, onResult, write: async (_, ...line) => resolve(line) })(delivery);
  });
}

it('moves directly to 31B on a 503, then enforces both daily caps', async () => {
  const request = vi.fn(() => response()).mockResolvedValueOnce(unavailable(503));
  const llm = createLLM({ ...env, LLM_DAILY_BUDGET_REQUESTS: '1' }, request);
  expect(await comment(llm)).toEqual([good, 'llm', backup]);
  expect(await comment(llm)).toEqual([good, 'llm', env.LLM_SECONDARY_MODEL]);
  expect(request).toHaveBeenCalledTimes(3);
  expect(await usage()).toEqual({ [env.LLM_MODEL]: 1, [backup]: 1, [env.LLM_SECONDARY_MODEL]: 1 });
});

it('tries Flash-Lite just once after two 503s and counts each model independently', async () => {
  const request = vi.fn(() => unavailable(503));
  const llm = createLLM(env, request);
  expect(await comment(llm)).toEqual([template(ball), 'template']);
  expect(request).toHaveBeenCalledTimes(3);
  expect(await usage()).toEqual({ [env.LLM_MODEL]: 1, [backup]: 1, [env.LLM_SECONDARY_MODEL]: 1 });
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

it('limits rolling minutes including failures and honors a lower shared Flash-Lite cap', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
  const request = vi.fn(() => response()).mockResolvedValueOnce(unavailable(503));
  const llm = createLLM({ ...env, LLM_RPM: '2', LLM_SECONDARY_RPM: '3' }, request);
  await llm('commentary');
  await llm('commentary');
  await Promise.all([1, 2, 3].map(() => llm('commentary', '', '', fallback)));
  expect(request).toHaveBeenCalledTimes(5);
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
  expect(await comment(llm)).toEqual([good, 'llm', backup]);
  expect(request).toHaveBeenCalledTimes(11);
  now.mockReturnValue(31000);
  let release;
  request.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  const onMiss = vi.fn();
  const trial = llm('commentary');
  await vi.waitFor(() => expect(release).toBeDefined());
  expect(await llm('commentary', '', '', { onMiss })).toBeNull();
  expect(onMiss).toHaveBeenCalledWith(env.LLM_MODEL, 'probe_pending');
  release(unavailable(503));
  expect(await trial).toBeNull();
  now.mockReturnValue(60999);
  expect(await llm('commentary', '', '', { onMiss })).toBeNull();
  expect(onMiss).toHaveBeenLastCalledWith(env.LLM_MODEL, 'breaker_open');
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
  ['wicket', { batter_runs: 0, is_wicket: true }],
  ['four', { batter_runs: 4 }],
  ['six', { batter_runs: 6 }],
  ['completed over', { batter_runs: 0, ball_in_over: 6 }],
  ['six ending an over', { batter_runs: 6, ball_in_over: 6 }],
  ['dot', { batter_runs: 0 }],
  ['single', { batter_runs: 1 }],
  ['two', { batter_runs: 2 }],
  ['three', { batter_runs: 3 }],
  ['wide', { batter_runs: 0, extra_type: 'wide', extra_runs: 1 }],
  ['no ball', { batter_runs: 0, extra_type: 'noball', extra_runs: 1 }],
])('tries Flash-Lite after both Gemmas miss a %s', async (_, fields) => {
  const delivery = { ...ball, ...fields };
  const request = vi.fn((_, { body }) => response(JSON.parse(JSON.parse(body).contents[0].parts[0].text)))
    .mockResolvedValueOnce(unavailable(500)).mockResolvedValueOnce(unavailable(500));
  const result = await comment(createLLM(env, request), delivery);
  expect(result).toEqual([expect.any(String), 'llm', env.LLM_SECONDARY_MODEL]);
  expect(request.mock.calls.map(([url]) => url.split('/models/')[1].split(':')[0]))
    .toEqual([env.LLM_MODEL, backup, env.LLM_SECONDARY_MODEL]);
});

it.each(['failure', 'timeout', 'breaker', 'rpm', 'invalid output'])(
  'after Gemma %s ordinary and priority balls both reach Flash-Lite', async reason => {
    const request = vi.fn(() => unavailable(500));
    const llm = createLLM({ ...env, LLM_RPM: reason === 'rpm' ? '1' : '20' }, request);
    const warmup = reason === 'breaker' ? 5 : reason === 'rpm' ? 1 : 0;
    for (let i = 0; i < warmup; i++) await llm('commentary');
    request.mockClear();
    request.mockImplementation((url, { body }) => {
      if (url.includes(env.LLM_SECONDARY_MODEL)) return response(JSON.parse(JSON.parse(body).contents[0].parts[0].text));
      if (reason === 'timeout') throw new DOMException('timeout', 'TimeoutError');
      if (reason === 'invalid output') return response('Arin Vale scores 9 runs off Rune Frost!');
      return unavailable(500);
    });
    const ordinary = { ...ball, batter_runs: 1, ball_in_over: 6 };
    for (const delivery of [ordinary, ball]) {
      expect(await comment(llm, delivery)).toEqual([expect.any(String), 'llm', env.LLM_SECONDARY_MODEL]);
    }
    expect((await usage())[env.LLM_SECONDARY_MODEL]).toBe(2);
  });

it('counts failed and concurrent ordinary attempts separately within 12 shared rolling starts', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
  const request = vi.fn(() => response()).mockResolvedValueOnce(unavailable(503));
  const llm = createLLM(live, request);
  const ordinary = () => llm('commentary', '', '', { ...fallback, priority: false });
  const priority = () => llm('commentary', '', '', fallback);
  await ordinary();
  now.mockReturnValue(2000);
  await priority();
  await Promise.all(Array.from({ length: 12 }, ordinary));
  expect(request).toHaveBeenCalledTimes(9);
  expect(await ordinary()).toBeNull();
  await Promise.all([priority(), llm('ask'), llm('moderation')]);
  expect(await priority()).toBeNull();
  expect(await usage()).toEqual({ [env.LLM_SECONDARY_MODEL]: 12 });
  now.mockReturnValue(60999);
  expect(await ordinary()).toBeNull();
  now.mockReturnValue(61000);
  expect(await ordinary()).toMatchObject({ text: good });
  expect(request).toHaveBeenCalledTimes(13);
});

it('keeps daily priority and Ask reserves as ordinary balls gain Flash-Lite access', async () => {
  const llm = createLLM(live, () => response());
  const used = count => pool.query(`
    INSERT INTO ai_usage (day, model, llm_calls) VALUES ((now() AT TIME ZONE 'UTC')::date, $1, $2)
    ON CONFLICT (day, model) DO UPDATE SET llm_calls = EXCLUDED.llm_calls`, [env.LLM_SECONDARY_MODEL, count]);
  await used(262);
  expect(await llm('commentary', '', '', { ...fallback, priority: false })).toBeNull();
  await used(349);
  expect(await llm('commentary', '', '', fallback)).toBeTruthy();
  expect(await llm('commentary', '', '', fallback)).toBeNull();
  expect(await llm('ask')).toBeTruthy();
  expect(await llm('moderation')).toBeTruthy();
  expect(await usage()).toEqual({ [env.LLM_SECONDARY_MODEL]: 352 });
});

it.each(['stale', 'disconnected'])('rechecks a %s job before fallback', async reason => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
  let connected = true;
  const delivery = { ...ball };
  const request = vi.fn(() => {
    if (reason === 'stale') now.mockReturnValue(11000);
    else connected = false;
    return unavailable(503);
  });
  const llm = createLLM(env, request);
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
  expect(await usage()).toEqual({ [env.LLM_MODEL]: 1, [backup]: 1, [env.LLM_SECONDARY_MODEL]: 1 });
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

it('runs four workers, holds 200, falls back on overflow and rechecks the room', async () => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const llm = vi.fn(() => pending);
  let connected = true;
  const write = vi.fn(async () => {});
  const onResult = vi.fn();
  const enqueue = createCommentaryQueue({ connected: () => connected, llm, write, onResult });
  for (let seq = 1; seq <= 205; seq++) enqueue({ ...ball, seq });
  expect(llm).toHaveBeenCalledTimes(4);
  expect(write).toHaveBeenCalledTimes(1);
  expect(write.mock.calls[0]).toMatchObject([{ seq: 205 }, expect.any(String), 'template']);
  expect(onResult).toHaveBeenCalledWith(env.LLM_MODEL, 'queue_full');
  connected = false;
  enqueue({ ...ball, seq: 206 });
  release({ text: good, model: env.LLM_MODEL });
  await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(206));
  expect(new Set(write.mock.calls.map(([b]) => b.seq)).size).toBe(206);
  expect(llm).toHaveBeenCalledTimes(4);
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
  const onResult = createCommentaryLog(log);
  const request = vi.fn(() => response('untrusted content')).mockResolvedValueOnce(unavailable(503))
    .mockResolvedValueOnce(unavailable(429));
  const llm = createLLM(env, request);
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  try {
    const run = () => new Promise(resolve => {
      createCommentaryQueue({ llm, onResult, connected: () => true, write: async () => resolve() })(ball);
    });
    await run();
    await run();
    request.mockImplementation(() => response());
    await run();
    await run();
    expect(log).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(60000);
    expect(log).toHaveBeenLastCalledWith('Commentary counts', {
      [env.LLM_MODEL + '/success']: 2,
      [env.LLM_MODEL + '/503']: 1, [backup + '/429']: 2,
      [env.LLM_MODEL + '/validation']: 1,
      [env.LLM_SECONDARY_MODEL + '/validation']: 2,
    });
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/Arin|Rune|dummy|untrusted|Rephrase/);
  } finally {
    vi.useRealTimers();
  }
});

it.each([['LLM_RPM', 'rpm'], ['LLM_DAILY_BUDGET_REQUESTS', 'budget']])(
  'allows ordinary balls up to the full Gemma %s cap', async (key, reason) => {
    const onMiss = vi.fn();
    const llm = createLLM({ ...env, [key]: '4' }, () => response());
    for (let i = 0; i < 4; i++) await llm('commentary', '', '', { priority: false, onMiss });
    expect(onMiss).not.toHaveBeenCalled();
    expect(await llm('commentary', '', '', { onMiss })).toBeNull();
    expect(onMiss).toHaveBeenCalledWith(env.LLM_MODEL, reason);
    expect(await comment(llm)).toEqual([good, 'llm', backup]);
    expect(await usage()).toEqual({ [env.LLM_MODEL]: 4, [backup]: 1 });
  });

it('distinguishes stale jobs, configuration and reservation errors without sending a request', async () => {
  const request = vi.fn();
  const onMiss = vi.fn();
  const llm = createLLM(env, request);
  await comment(llm, { ...ball, created_at: 0 }, () => true, onMiss);
  for (const config of [{ LLM_PROVIDER: 'none' }, { LLM_API_KEY: '' }, { LLM_TIMEOUT_MS: '0' }, { LLM_MODEL: '' }]) {
    await createLLM({ ...env, ...config }, request)('commentary', '', '', { onMiss });
  }
  vi.spyOn(pool, 'query').mockRejectedValueOnce(new Error('private'));
  await llm('commentary', '', '', { onMiss });
  expect(onMiss.mock.calls.map(([, reason]) => reason))
    .toEqual(['stale', 'disabled', 'missing_key', 'invalid_timeout', 'missing_model', 'admission_error']);
  expect(request).not.toHaveBeenCalled();
});

it('rejects a missing wicket and reports empty rooms, timeout and validation separately', async () => {
  const onMiss = vi.fn();
  const request = vi.fn(() => response('Rune Frost and Arin Vale.'))
    .mockRejectedValueOnce(new DOMException('private', 'TimeoutError'));
  const llm = createLLM(env, request);
  const run = connected => new Promise(resolve => {
    createCommentaryQueue({ llm, onResult: onMiss, connected: () => connected, write: async (_, t, s) => resolve(s) })(
      { ...ball, batter_runs: 0, is_wicket: true });
  });
  expect(await run(false)).toBe('template');
  expect(await run(true)).toBe('template');
  expect(onMiss.mock.calls).toEqual([[env.LLM_MODEL, 'empty_room'], [env.LLM_MODEL, 'timeout'],
    [backup, 'validation'], [env.LLM_SECONDARY_MODEL, 'validation']]);
});

it('leaves time for the secondary after a slow 503', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(0);
  const timeout = vi.spyOn(AbortSignal, 'timeout');
  const request = vi.fn(() => response()).mockImplementationOnce(() => {
    now.mockReturnValue(3900);
    return unavailable(503);
  });
  const llm = createLLM({ ...env, LLM_TIMEOUT_MS: '4000' }, request);
  expect(await comment(llm)).toEqual([good, 'llm', backup]);
  expect(timeout.mock.calls).toEqual([[4000], [3100]]);
});

const live = { ...env, LLM_RPM: '24', LLM_DAILY_BUDGET_REQUESTS: '10000',
  LLM_SECONDARY_RPM: '12', LLM_TIMEOUT_MS: '4000' };

it.each([[200, 22, 0], [503, 6, 22]])(
  'measures rolling attempts at 2.8s with Ask and moderation when 26B returns %i',
  async (status, primaryPeak, backupPeak) => {
    const now = vi.spyOn(Date, 'now');
    const starts = { [env.LLM_MODEL]: [], [backup]: [], [env.LLM_SECONDARY_MODEL]: [] };
    const llm = createLLM(live, (url, { body }) => {
      const model = url.split('/models/')[1].split(':')[0];
      starts[model].push(Date.now());
      if (model === env.LLM_MODEL && status === 503) return unavailable(503);
      const { contents, generationConfig } = JSON.parse(body);
      return response(generationConfig.maxOutputTokens === 8 ? 'SAFE' : JSON.parse(contents[0].parts[0].text));
    });
    for (let seq = 1; seq <= 100; seq++) {
      now.mockReturnValue(seq * 2800);
      const delivery = nextDelivery({ cycle: 1, next_seq: seq });
      const [, source, model] = await comment(llm, { ...ball, ...delivery, seq });
      expect(source).toBe('llm');
      expect(model).toBe(status === 503 ? backup : env.LLM_MODEL);
      if (seq % 6 === 0) await Promise.all([
        answerQuestion('demo', 'current score', llm), isAbusive('Great game!', llm),
      ]);
    }
    const peak = times => Math.max(0, ...times.map(end =>
      times.filter(t => t > end - 60000 && t <= end).length));
    expect(Object.values(starts).map(peak)).toEqual([primaryPeak, backupPeak, 8]);
    expect(starts[env.LLM_SECONDARY_MODEL]).toHaveLength(32);
    expect(await usage()).toEqual(Object.fromEntries(Object.entries(starts)
      .filter(([, times]) => times.length).map(([model, times]) => [model, times.length])));
  });

it('keeps Flash-Lite available for boundaries during a minute of ordinary Gemma misses', async () => {
  const now = vi.spyOn(Date, 'now');
  const onResult = vi.fn();
  const llm = createLLM(live, (url, { body }) => url.includes(env.LLM_SECONDARY_MODEL)
    ? response(JSON.parse(JSON.parse(body).contents[0].parts[0].text)) : unavailable(503));
  const lines = [];
  for (let seq = 1; seq <= 22; seq++) {
    now.mockReturnValue(seq * 2800);
    const delivery = { ...ball, seq, batter_runs: seq <= 18 ? 1 : 4 };
    const [, source, model] = await comment(llm, delivery, () => true, onResult);
    lines.push(model ?? source);
  }
  const flash = env.LLM_SECONDARY_MODEL;
  expect(lines).toEqual([...Array(8).fill(flash), ...Array(10).fill('template'), ...Array(4).fill(flash)]);
  await vi.waitFor(() => expect(onResult.mock.calls.filter(([, reason]) => reason === 'success'))
    .toEqual(Array(12).fill([flash, 'success'])));
  expect((await usage())[flash]).toBe(12);
});

it('keeps up at 2.8s with 4s primary timeouts and 3.9s backup responses', async () => {
  vi.useFakeTimers();
  try {
    vi.spyOn(pool, 'query').mockResolvedValue({ rows: [{ day: '2026-12-23' }] });
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), ms);
      return controller.signal;
    });
    const llm = createLLM(live, (url, { signal }) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason));
      if (url.includes(backup)) setTimeout(() => resolve(response('Arin Vale scores 1 run off Rune Frost!')), 3900);
    }));
    const lines = [];
    const enqueue = createCommentaryQueue({ llm, connected: () => true, onResult: vi.fn(),
      write: async (b, _, source, model) => lines.push([b.seq, Date.now() - b.created_at, source, model]) });
    for (let seq = 1; seq <= 32; seq++) {
      enqueue({ ...ball, seq, batter_runs: 1 });
      await vi.advanceTimersByTimeAsync(2800);
    }
    await vi.advanceTimersByTimeAsync(10000);
    expect(new Set(lines.map(([seq]) => seq)).size).toBe(32);
    expect(Math.max(...lines.map(([, age]) => age))).toBe(7900);
    for (const line of lines) expect(line.slice(2)).toEqual(['llm', backup]);
  } finally {
    vi.useRealTimers();
  }
});

it('keeps provider headroom even with oversized settings and concurrent calls', async () => {
  const llm = createLLM({ ...live, LLM_RPM: '30', LLM_SECONDARY_RPM: '15' }, () => response());
  for (const route of ['primary', 'backup']) {
    await Promise.all(Array.from({ length: 30 }, () => llm('commentary', '', '', { route })));
  }
  await Promise.all(Array.from({ length: 16 }, (_, i) => llm(i % 2 ? 'ask' : 'moderation')));
  expect(await usage()).toEqual({ [env.LLM_MODEL]: 24, [backup]: 24, [env.LLM_SECONDARY_MODEL]: 12 });
});

it('stops at the UTC daily ceilings even with oversized configured budgets', async () => {
  for (const model of [env.LLM_MODEL, backup, env.LLM_SECONDARY_MODEL]) {
    await pool.query(`INSERT INTO ai_usage (day, model, llm_calls)
      VALUES ((now() AT TIME ZONE 'UTC')::date, $1, $2)`, [model, model === env.LLM_SECONDARY_MODEL ? 450 : 10000]);
  }
  const request = vi.fn(() => response());
  const llm = createLLM({ ...live, LLM_DAILY_BUDGET_REQUESTS: '14400', LLM_SECONDARY_DAILY_BUDGET: '500' }, request);
  expect(await comment(llm)).toEqual([template(ball), 'template']);
  expect(await llm('ask')).toBeNull();
  expect(request).not.toHaveBeenCalled();
});

it('makes no LLM call and no reservation without a viewer, and calls with one', async () => {
  const request = vi.fn(() => response());
  const llm = createLLM(env, request);
  expect(await comment(llm, { ...ball }, () => false)).toEqual([template(ball), 'template']);
  expect(request).not.toHaveBeenCalled();
  expect(await usage()).toEqual({});
  expect(await comment(llm, { ...ball }, () => true)).toEqual([good, 'llm', env.LLM_MODEL]);
  expect(request).toHaveBeenCalledTimes(1);
});

it('limits Flash-Lite commentary to 2 a minute, keeping the last slot for priority balls', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
  const request = vi.fn(() => response());
  const llm = createLLM({ ...env, LLM_SECONDARY_COMMENTARY_RPM: undefined }, request);
  const ordinary = () => llm('commentary', '', '', { ...fallback, priority: false });
  const priority = () => llm('commentary', '', '', fallback);
  expect(await ordinary()).toMatchObject({ text: good });
  expect(await ordinary()).toBeNull();
  expect(await priority()).toMatchObject({ text: good });
  expect(await priority()).toBeNull();
  expect((await llm('ask')).text).toBe(good);
  now.mockReturnValue(61000);
  expect(await priority()).toMatchObject({ text: good });
  expect(request).toHaveBeenCalledTimes(4);
});

const nv = { ...env, NVIDIA_API_KEY: 'nvapi-dummy', NVIDIA_MODEL: 'meta/llama-3.1-8b-instruct' };
const chat = (text = good, finish_reason = 'stop') =>
  Response.json({ choices: [{ finish_reason, message: { content: text } }] });
const viaNvidia = nvidia => vi.fn(url => url.includes('nvidia.com') ? nvidia(url) : response());

it('NVIDIA writes the line first with a short capped request, a 2000 ms timeout and no ai_usage row', async () => {
  const timeout = vi.spyOn(AbortSignal, 'timeout');
  const request = viaNvidia(() => chat());
  expect(await comment(createLLM(nv, request))).toEqual([good, 'llm', nv.NVIDIA_MODEL]);
  expect(request).toHaveBeenCalledTimes(1);
  const [url, options] = request.mock.calls[0];
  expect(url).toBe('https://integrate.api.nvidia.com/v1/chat/completions');
  expect(options.headers.Authorization).toBe('Bearer nvapi-dummy');
  const body = JSON.parse(options.body);
  expect(body).toMatchObject({ model: nv.NVIDIA_MODEL, max_tokens: 48, stream: false });
  expect(body.messages.map(m => m.role)).toEqual(['system', 'user']);
  expect(body.messages[1].content).toBe('Arin Vale hits 4 runs off Rune Frost!');
  expect(timeout.mock.calls).toEqual([[2000]]);
  expect(await usage()).toEqual({});
});

it.each([
  ['429', () => new Response(null, { status: 429, headers: { 'Retry-After': '30' } })],
  ['503', () => unavailable(503)],
  ['timeout', () => { throw new DOMException('private', 'TimeoutError'); }],
  ['rejected output', () => chat('Arin Vale scores 9 runs off Rune Frost!')],
  ['truncated output', () => chat(good, 'length')],
])('falls back to the Gemini chain after NVIDIA %s', async (reason, nvidia) => {
  const onResult = vi.fn();
  const request = viaNvidia(nvidia);
  const llm = createLLM(nv, request);
  expect(await comment(llm, { ...ball }, () => true, onResult)).toEqual([good, 'llm', env.LLM_MODEL]);
  expect(onResult.mock.calls[0][0]).toBe(nv.NVIDIA_MODEL);
  expect(onResult.mock.calls[0][1]).toBe({ 'rejected output': 'validation', 'truncated output': 'validation' }[reason] ?? reason);
  expect(JSON.stringify(onResult.mock.calls)).not.toContain('nvapi');
  if (reason === '429') {
    await comment(llm);
    expect(request.mock.calls.filter(([url]) => url.includes('nvidia.com'))).toHaveLength(1); // paused
  }
});

it('stays under 30 NVIDIA requests a minute', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
  const request = viaNvidia(() => chat());
  const llm = createLLM(nv, request);
  const run = () => llm('commentary', '', 'fact', { route: 'nvidia' });
  for (let i = 0; i < 25; i++) expect(await run()).toBeTruthy();
  expect(await run()).toBeNull();
  now.mockReturnValue(61000);
  expect(await run()).toBeTruthy();
});

it('never calls NVIDIA without a key or a viewer', async () => {
  const request = viaNvidia(() => chat());
  expect(await comment(createLLM({ ...nv, NVIDIA_API_KEY: '' }, request))).toEqual([good, 'llm', env.LLM_MODEL]);
  expect(await comment(createLLM(nv, request), { ...ball }, () => false)).toEqual([template(ball), 'template']);
  expect(request.mock.calls.some(([url]) => url.includes('nvidia.com'))).toBe(false);
});

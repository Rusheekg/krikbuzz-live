import { pool } from './db.js';

const minute = 60_000;

// The conditional upsert serializes callers competing for the last request.
async function reserve(model, limit) {
  const { rows } = await pool.query(`
    INSERT INTO ai_usage (day, model, llm_calls)
    VALUES ((now() AT TIME ZONE 'UTC')::date, $1, 1)
    ON CONFLICT (day, model) DO UPDATE SET llm_calls = ai_usage.llm_calls + 1
    WHERE ai_usage.llm_calls < $2 RETURNING day::text`, [model, limit]);
  return rows[0]?.day;
}

function retryAfter(response) {
  const value = response.headers?.get('retry-after')?.trim();
  if (!value) return minute;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : minute;
}

function modelGate(model, rpm, budget, reserved = 0, ordinaryRpm, commentaryRpm) {
  const starts = [];
  let failures = 0;
  let openUntil = 0;
  let pausedUntil = 0;
  let probing = false;

  function blocked(commentary, priority) {
    const now = Date.now();
    if (now < pausedUntil) return '429';
    if (probing) return 'probe_pending';
    if (now < openUntil) return 'breaker_open';
    while (starts.length && starts[0].time <= now - minute) starts.shift();
    if (!Number.isSafeInteger(rpm) || starts.length >= rpm) return 'rpm';
    if (commentary && commentaryRpm !== undefined) {
      if (!Number.isSafeInteger(commentaryRpm) || starts.filter(start => start.commentary).length >= commentaryRpm) return 'rpm';
      // Leave the last commentary slot for wickets and boundaries.
      const ordinaryCap = Math.min(ordinaryRpm, commentaryRpm - 1);
      if (!priority && starts.filter(start => start.ordinary).length >= ordinaryCap) return 'rpm';
    } else if (commentary && !priority && ordinaryRpm !== undefined &&
        starts.filter(start => start.ordinary).length >= ordinaryRpm) return 'rpm';
  }

  async function admit(commentary, priority, skipReason) {
    let limit = commentary ? budget - reserved : budget;
    if (!model) return 'missing_model';
    const skip = skipReason();
    if (skip) return skip;
    if (!Number.isSafeInteger(budget) || !Number.isSafeInteger(limit) ||
        limit <= 0 || limit > budget) return 'budget';
    if (commentary && ordinaryRpm !== undefined && !priority) limit -= Math.ceil(limit / 4);
    if (!limit) return 'budget';
    const reason = blocked(commentary, priority);
    if (reason) return reason;
    const day = await reserve(model, limit);
    if (!day) return 'budget';
    // Recheck after the asynchronous reservation, releasing unused quota.
    const denied = blocked(commentary, priority) || skipReason();
    if (denied) {
      await pool.query('UPDATE ai_usage SET llm_calls=llm_calls-1 WHERE day=$1 AND model=$2', [day, model]);
      return denied;
    }
    probing = openUntil !== 0;
    starts.push({ time: Date.now(), ordinary: commentary && !priority, commentary });
    return { probe: probing };
  }

  function finish(success, response, probe) {
    if (response?.status === 429) {
      pausedUntil = Math.max(pausedUntil, Date.now() + retryAfter(response));
    }
    // Late completions from before the breaker opened cannot close it.
    if (openUntil && !probe) return;
    probing = false;
    if (success) {
      failures = 0;
      openUntil = 0;
    } else if (++failures >= 5) {
      openUntil = Date.now() + 30_000;
    }
  }

  return { model, admit, finish };
}

async function readLine(response) {
  if (!response.ok) return null;
  const candidate = (await response.json()).candidates?.[0];
  if (candidate?.finishReason !== 'STOP') return null;
  return clean(candidate.content.parts.filter(p => !p.thought).map(p => p.text).join(''));
}

function clean(text) {
  const line = text?.trim();
  if (!line || line.length > 200 || /[\r\n<>|]|\b(thoughts?|thinking|reasoning|analysis)\b/i.test(line)) return null;
  return line;
}

async function readChat(response) {
  if (!response.ok) return null;
  const choice = (await response.json()).choices?.[0];
  return choice?.finish_reason === 'stop' ? clean(choice.message?.content) : null;
}

const nvidiaUrl = 'https://integrate.api.nvidia.com/v1/chat/completions';
const nvidiaRpm = 25; // stays under NVIDIA's 30 a minute

export function createLLM(env = process.env, request = fetch) {
  const { LLM_PROVIDER, LLM_API_KEY } = env;
  const enabled = ['google', 'gemini'].includes(LLM_PROVIDER);
  const rpm = Math.min(24, Number(env.LLM_RPM));
  const budget = Math.min(10000, Number(env.LLM_DAILY_BUDGET_REQUESTS));
  const primary = modelGate(env.LLM_MODEL ?? 'gemma-4-26b-a4b-it', rpm, budget);
  const backup = modelGate('gemma-4-31b-it', rpm, budget);
  const flashRpm = Math.min(12, Number(env.LLM_SECONDARY_RPM));
  const secondary = modelGate(env.LLM_SECONDARY_MODEL ?? 'gemini-3.5-flash-lite',
    flashRpm, Math.min(450, Number(env.LLM_SECONDARY_DAILY_BUDGET)),
    Number(env.LLM_SECONDARY_RESERVED), 8, Number(env.LLM_SECONDARY_COMMENTARY_RPM ?? 2));

  const nv = { model: env.NVIDIA_MODEL || 'meta/llama-3.1-8b-instruct', starts: [], pausedUntil: 0 };

  // Free tier: no daily budget or ai_usage row. Any miss falls through to the Gemini chain.
  async function nvidia(instruction, fact, { skipReason, onMiss, expires }) {
    const miss = reason => {
      onMiss?.(nv.model, reason);
      return null;
    };
    const now = Date.now();
    const skip = skipReason();
    if (skip) return miss(skip);
    if (!env.NVIDIA_API_KEY) return miss('missing_key');
    if (now < nv.pausedUntil) return miss('429');
    while (nv.starts.length && nv.starts[0] <= now - minute) nv.starts.shift();
    if (nv.starts.length >= nvidiaRpm) return miss('rpm');
    nv.starts.push(now);
    let response, text;
    try {
      response = await request(nvidiaUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.NVIDIA_API_KEY },
        body: JSON.stringify({
          model: nv.model, max_tokens: 48, temperature: 0.3, stream: false,
          messages: [{ role: 'system', content: instruction }, { role: 'user', content: String(fact) }],
        }),
        signal: AbortSignal.timeout(Math.max(1, Math.floor(Math.min(2000, expires - now)))),
      });
      if (response.status === 429) nv.pausedUntil = Date.now() + retryAfter(response);
      text = await readChat(response);
    } catch (error) {
      // Never surface provider errors: they can carry credentials or untrusted text.
      return miss(error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'timeout' : 'provider');
    }
    return text ? { text, model: nv.model } : miss(response.ok ? 'validation' : String(response.status));
  }

  async function generate(kind, instruction, data, {
    route = 'primary', skipReason = () => null, priority = true, onMiss, expires = Infinity,
  } = {}) {
    const commentary = kind === 'commentary';
    if (commentary && route === 'nvidia') return nvidia(instruction, data, { skipReason, onMiss, expires });
    const gate = !commentary || route === 'flash' ? secondary : route === 'backup' ? backup : primary;
    const timeout = kind === 'moderation' ? 2000 : Number(env.LLM_TIMEOUT_MS ?? 2000);
    const miss = reason => {
      onMiss?.(gate.model, reason);
      return null;
    };
    if (!enabled) return miss('disabled');
    if (!LLM_API_KEY) return miss('missing_key');
    if (!Number.isSafeInteger(timeout) || timeout <= 0) return miss('invalid_timeout');
    const url = 'https://generativelanguage.googleapis.com/v1beta/models/' +
      encodeURIComponent(gate.model) + ':generateContent';
    const headers = { 'Content-Type': 'application/json', 'x-goog-api-key': LLM_API_KEY };
    const body = JSON.stringify({
      systemInstruction: { parts: [{ text: instruction }] },
      contents: [{ role: 'user', parts: [{ text: JSON.stringify(data) }] }],
      generationConfig: {
        thinkingConfig: { thinkingLevel: 'minimal', includeThoughts: false },
        maxOutputTokens: kind === 'moderation' ? 8 : 64,
      },
    });

    let permit;
    try {
      permit = await gate.admit(commentary, priority, skipReason);
    } catch {
      return miss('admission_error'); // Never send an unmetered request on a database error.
    }
    if (typeof permit === 'string') return miss(permit);
    let response, text;
    try {
      const spare = commentary && priority && gate !== secondary ? Math.min(3000, timeout) : 0;
      const remaining = expires - Date.now();
      const duration = Math.min(timeout, Math.max(remaining - spare, remaining / 2));
      const signal = AbortSignal.timeout(Math.max(1, Math.floor(duration)));
      response = await request(url, { method: 'POST', body, headers, signal });
      text = await readLine(response);
    } catch (error) {
      // Provider errors can contain credentials or untrusted response text.
      return miss(error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'timeout' : 'provider');
    } finally {
      gate.finish(Boolean(text), response, permit.probe);
    }
    if (text) return { text, model: gate.model };
    miss(response.ok ? 'validation' : String(response.status));
    return null;
  }
  generate.nvidia = Boolean(env.NVIDIA_API_KEY);
  return generate;
}

export const generate = createLLM();

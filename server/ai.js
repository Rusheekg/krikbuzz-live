import { setTimeout as sleep } from 'node:timers/promises';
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

function modelGate(model, rpm, budget, reserved = 0, commentaryRpm = rpm) {
  const starts = [];
  let failures = 0;
  let openUntil = 0;
  let pausedUntil = 0;
  let probing = false;

  function blocked(commentary, priority) {
    const now = Date.now();
    if (now < pausedUntil) return '429';
    if (probing || now < openUntil) return 'skipped';
    while (starts.length && starts[0].time <= now - minute) starts.shift();
    if (!Number.isSafeInteger(rpm) || starts.length >= rpm) return 'rpm';
    if (commentary) {
      const used = starts.filter(start => start.commentary).length;
      // Leave headroom for a burst of wickets and boundaries.
      const cap = priority ? commentaryRpm : Math.floor(commentaryRpm * 0.75);
      if (used >= cap) return 'rpm';
    }
  }

  async function admit(commentary, priority, canAttempt) {
    let limit = commentary ? budget - reserved : budget;
    if (!model || !canAttempt()) return 'skipped';
    if (!Number.isSafeInteger(budget) || !Number.isSafeInteger(limit) ||
        limit <= 0 || limit > budget) return 'budget';
    if (commentary && !priority) limit -= Math.ceil(limit / 4);
    if (!limit) return 'budget';
    const reason = blocked(commentary, priority);
    if (reason) return reason;
    const day = await reserve(model, limit);
    if (!day) return 'budget';
    // Recheck after the asynchronous reservation, releasing unused quota.
    const denied = blocked(commentary, priority) || (!canAttempt() && 'skipped');
    if (denied) {
      await pool.query('UPDATE ai_usage SET llm_calls=llm_calls-1 WHERE day=$1 AND model=$2', [day, model]);
      return denied;
    }
    probing = openUntil !== 0;
    starts.push({ time: Date.now(), commentary });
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

  return { model, admit, finish, blocked };
}

async function readLine(response) {
  if (!response.ok) return null;
  const candidate = (await response.json()).candidates?.[0];
  if (candidate?.finishReason !== 'STOP') return null;
  const line = candidate.content.parts.filter(p => !p.thought).map(p => p.text).join('').trim();
  if (!line || line.length > 200 || /[\r\n<>|]|\b(thoughts?|thinking|reasoning|analysis)\b/i.test(line)) return null;
  return line;
}

export function createLLM(env = process.env, request = fetch, delay = sleep) {
  const { LLM_PROVIDER, LLM_API_KEY } = env;
  const enabled = ['google', 'gemini'].includes(LLM_PROVIDER) && LLM_API_KEY;
  const primary = modelGate(env.LLM_MODEL ?? 'gemma-4-26b-a4b-it',
    Number(env.LLM_RPM), Number(env.LLM_DAILY_BUDGET_REQUESTS));
  const rpm = Number(env.LLM_SECONDARY_RPM);
  const secondary = modelGate(env.LLM_SECONDARY_MODEL ?? 'gemini-3.5-flash-lite',
    rpm, Number(env.LLM_SECONDARY_DAILY_BUDGET), Number(env.LLM_SECONDARY_RESERVED), Math.floor(rpm / 2));

  return async function generate(kind, instruction, data, {
    fallback = false, canAttempt = () => true, priority = true, onMiss, expires = Infinity,
  } = {}) {
    const commentary = kind === 'commentary';
    const gate = commentary && !fallback ? primary : secondary;
    const timeout = kind === 'moderation' ? 2000 : Number(env.LLM_TIMEOUT_MS ?? 2000);
    const miss = reason => {
      onMiss?.(gate.model, reason);
      return null;
    };
    if (!enabled || !Number.isSafeInteger(timeout) || timeout <= 0) return miss('skipped');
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

    for (let attempt = 0; attempt < 2; attempt++) {
      let permit;
      try {
        permit = await gate.admit(commentary, priority, canAttempt);
      } catch {
        return miss('skipped'); // Never send an unmetered request on a database error.
      }
      if (typeof permit === 'string') return miss(permit);
      let response, text;
      try {
        // Keep time for Flash-Lite if a slow primary retry would use up
        // the entire ten-second freshness window on a key delivery.
        const spare = commentary && priority && !fallback ? Math.min(3000, timeout) : 0;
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
      if (gate !== primary || response.status !== 503 || attempt || !canAttempt()) return null;
      const reason = gate.blocked(true, priority);
      if (reason) return miss(reason);
      await delay(300 + Math.floor(Math.random() * 501));
    }
    return null;
  };
}

export const generate = createLLM();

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

  function available(commentary) {
    const now = Date.now();
    if (probing || now < openUntil || now < pausedUntil) return false;
    while (starts.length && starts[0].time <= now - minute) starts.shift();
    return starts.length < rpm &&
      (!commentary || starts.filter(start => start.commentary).length < commentaryRpm);
  }

  async function admit(commentary, canAttempt) {
    const limit = commentary ? budget - reserved : budget;
    if (!model || !Number.isSafeInteger(budget) || !Number.isSafeInteger(rpm) ||
        !Number.isSafeInteger(limit) || limit <= 0 || limit > budget ||
        !available(commentary) || !canAttempt()) return false;

    const day = await reserve(model, limit);
    if (!day) return false;
    // A concurrent request may have taken the last RPM slot, started the
    // single probe or opened the breaker while PostgreSQL was reserving.
    if (!available(commentary) || !canAttempt()) {
      await pool.query('UPDATE ai_usage SET llm_calls=llm_calls-1 WHERE day=$1 AND model=$2', [day, model]);
      return false;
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

  return { model, admit, finish, available };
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

  return async function generate(kind, instruction, data, { fallback = false, canAttempt = () => true } = {}) {
    const commentary = kind === 'commentary';
    const gate = commentary && !fallback ? primary : secondary;
    const timeout = kind === 'moderation' ? 2000 : Number(env.LLM_TIMEOUT_MS ?? 2000);
    if (!enabled || !Number.isSafeInteger(timeout) || timeout <= 0) return null;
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
        permit = await gate.admit(commentary, canAttempt);
      } catch {
        return null; // Never send an unmetered request on a database error.
      }
      if (!permit) return null;
      let response, text;
      try {
        response = await request(url, { method: 'POST', body, headers, signal: AbortSignal.timeout(timeout) });
        text = await readLine(response);
      } catch {
        // Provider errors can contain credentials or untrusted response text.
        return null;
      } finally {
        gate.finish(Boolean(text), response, permit.probe);
      }
      if (text) return { text, model: gate.model };
      if (gate !== primary || response.status !== 503 || attempt || !gate.available(true) || !canAttempt()) return null;
      await delay(300 + Math.floor(Math.random() * 501));
    }
    return null;
  };
}

export const generate = createLLM();

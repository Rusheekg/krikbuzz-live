import { pool } from './db.js';

const minute = 60_000;

// Reserve before sending, including attempts that subsequently time out.
// The conditional upsert serializes callers competing for the last request.
async function reserve(limit) {
  const { rowCount } = await pool.query(`
    INSERT INTO ai_usage (day, llm_calls) VALUES ((now() AT TIME ZONE 'UTC')::date, 1)
    ON CONFLICT (day) DO UPDATE SET llm_calls = ai_usage.llm_calls + 1
    WHERE ai_usage.llm_calls < $1`, [limit]);
  return rowCount === 1;
}

export function createLLM(env = process.env, request = fetch) {
  const { LLM_PROVIDER, LLM_API_KEY, LLM_MODEL = 'gemma-4-26b-a4b-it' } = env;
  const budget = Number(env.LLM_DAILY_BUDGET_REQUESTS);
  const timeout = Number(env.LLM_TIMEOUT_MS ?? 2000);
  const enabled = ['google', 'gemini'].includes(LLM_PROVIDER) && LLM_API_KEY &&
    Number.isSafeInteger(budget) && Number.isSafeInteger(timeout) && timeout > 0;
  const url = 'https://generativelanguage.googleapis.com/v1beta/models/' +
    encodeURIComponent(LLM_MODEL) + ':generateContent';
  const starts = [];
  let pausedUntil = 0;
  let reserving = 0;

  return async function generate(kind, instruction, data) {
    const commentary = kind === 'commentary';
    const limit = commentary ? budget - 500 : budget;
    if (!enabled || limit <= 0 || Date.now() < pausedUntil) return null;
    if (commentary) {
      while (starts.length && starts[0] <= Date.now() - minute) starts.shift();
      if (starts.length + reserving >= 20) return null;
      reserving++;
    }
    try {
      try {
        if (!await reserve(limit)) return null;
      } finally {
        if (commentary) reserving--;
      }
      if (Date.now() < pausedUntil) return null;
      if (commentary) starts.push(Date.now());
      const response = await request(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': LLM_API_KEY },
        signal: AbortSignal.timeout(timeout),
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: instruction }] },
          contents: [{ role: 'user', parts: [{ text: JSON.stringify(data) }] }],
          generationConfig: {
            thinkingConfig: { thinkingLevel: 'minimal', includeThoughts: false },
            maxOutputTokens: kind === 'moderation' ? 8 : 64,
          },
        }),
      });
      if (response.status === 429 || response.status >= 500) pausedUntil = Date.now() + minute;
      if (!response.ok) return null;
      const candidate = (await response.json()).candidates?.[0];
      if (candidate?.finishReason !== 'STOP') return null;
      const line = candidate.content.parts.filter(p => !p.thought).map(p => p.text).join('').trim();
      if (!line || line.length > 200 || /[\r\n<>|]|\b(thoughts?|thinking|reasoning|analysis)\b/i.test(line)) return null;
      return line;
    } catch {
      // Provider errors can contain credentials or untrusted response text.
      return null;
    }
  };
}

export const generate = createLLM();

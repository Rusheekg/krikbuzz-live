# Walkthrough notes

Study notes for the three walkthrough questions in SPEC.md section 11. Each answer starts with the short version, then walks through the code. File and function names are real, so open them while you read.

---

## 1. A fan reconnects. How do they get the balls they missed?

**Short version.** The browser remembers the last ball number (`seq`) it saw. When it reconnects it says "I have everything up to N". The server first starts listening for new balls, then reads the missed balls from the database in order, sends them, and only then lets the held-back live balls through, skipping any it already sent.

**Why listen first.** If the server read the old balls first and then started listening, a ball committed in between would be lost. Listening first and holding live messages in a buffer closes that gap. Holding them means the same ball can arrive twice (once from the database, once from the buffer), so duplicates are dropped by `seq`.

### Step by step

1. **Client side, `client/src/useMatchStream.js`.**
   - A local `seq` variable holds the highest ball number received. `socket.onmessage` raises it for each `ball` message.
   - `connect()` opens `/ws?matchId=<id>&since=<seq>` (built by `socketUrl()` in `client/src/api.js`).
   - On first load the starting point is `initialSince(latest_seq)` in `client/src/feed.js`, which is the latest ball minus 30, so the fan sees recent history.
   - `socket.onclose` calls `schedule()`, which retries with a growing delay (`backoff()`: 1 s, 2 s, 4 s, up to 10 s). Because `seq` is kept in the closure, the retry resumes from the right place.

2. **Server checks the request, `subscribe()` in `server/hub.js`.**
   - The query string is parsed with the zod `subscription` schema (`server/schemas.js`). `since` must be digits only. Extra parameters or an unknown match close the socket with code 1008.

3. **Listen first, buffer.**
   - `subscribe()` adds a `deliver` function for this socket to the match's room (`rooms` map) and sets `buffer = []`. While `buffer` is an array, `deliver()` just pushes live messages into it.

4. **Replay from the database, `replay()`.**
   - It selects balls with `seq > since` ordered by `seq`, limit 1000. A subquery sets a `more` flag if there are over 1000 missing. It joins the player names and works out the chase target for second-innings balls.
   - `replayBall()` turns each row into the same `ball` message shape the live path uses, including the scoreboard.
   - For each row the server checks `row.seq === cursor + 1`. If not, it sends `error: replay_gap` and closes. It never sends a ball after a hole.

5. **Too many missed balls.** If `more` is true the server sends `replay_truncated` with `next_since` and closes the socket. The client's `pageThrough()` then calls `GET /api/matches/:id/balls?since=...&limit=500` repeatedly (`fetchBalls()` in `client/src/api.js`) and reconnects.

6. **Flush the buffer.** The server sets `buffer = null` and replays the held messages through `deliver()`. Now `deliver()` works in its normal mode:
   - A `ball` with `seq <= cursor` is dropped. That is the de-duplication.
   - Balls go into a `pending` map and are sent only when `pending` has `cursor + 1`. This also keeps order if two commits are acknowledged out of order.
   - Other events (`commentary`, `over_scored`, `leaderboard`, `match_end`) carry the `seq` of their ball. They wait in `afterBall` until that ball has been sent. So the leaderboard never shows before the ball that caused it.

7. **Commentary on replayed balls.** Replayed `ball` messages have no commentary text. After connecting, `resyncBalls()` reads recent balls over REST (which include commentary) and the reducer merges them by `seq` (`withBall()` in `client/src/feed.js`). A row that exists only gains its commentary.

8. **Heartbeat.** `attachHub()` pings every socket every 15 s. A socket with no pong by the next round is terminated. Closed sockets are removed from the room in `socket.once('close', ...)`.

### How the ball gets out in the first place

`tick()` in `server/sim.js` does the whole ball in one database transaction (`transaction()` in `server/db.js`): lock the `matches` row with `FOR UPDATE`, compute the delivery, insert into `balls` using `next_seq`, save the match row, score the over if it ended. **After** the commit it calls `broadcast()`. Fans can never receive a ball that was rolled back (`tests/ws.test.js` has a test for a failed COMMIT).

### What to say if asked about limits

- The hub keeps rooms in memory, so this works for one process.
- The tests that cover this are in `tests/ws.test.js`: five missed deliveries then live exactly once, commits on both sides of the replay snapshot, a hole in history, and truncation above 1000.

---

## 2. How is the AI stopped from inventing stats?

**Short version.** The AI never decides a fact. Our code decides it, from the database. The AI is only allowed to reword a sentence we already wrote, and then our code checks that its wording contains no new names, no new numbers and no unknown words. If the check fails, we throw the AI's text away and use our own sentence.

### The three AI features

**A. Commentary, `server/commentary.js`.**

- `delivery(ball)` builds three things from the database row: the `fact` (a plain sentence, for example "Arin Vale picks up 2 runs from Rune Frost."), a `vocabulary` list of extra words that are allowed for this kind of ball, and a `template` (the fallback line).
- `run(ball)` inside `createCommentaryQueue()` calls `rephrase()` with the fact. If the reply is rejected or there is none, it uses the template. For wickets, fours, sixes, 50s, 100s and innings endings it may try a second model first (`highlight()`).
- `hasOutcome()` is an extra check on the reply: a wicket line must say wicket words, a wide or no-ball line must name the extra, and a dot-ball line must say dot or no run.
- `storeLine()` writes the line with `WHERE commentary IS NULL`, so each ball gets one line, and records `commentary_source` (`llm` or `template`) and `commentary_model`.

**B. Ask the match, `server/ask.js`.**

- `matchIntent()` matches the question against nine regular expressions (top scorer, top wicket taker, current score, run rate, overs bowled, required run rate, last over runs, leaderboard leader, who is batting). No match means a refusal: "I can't answer that from the match data." The provider is not called.
- `compute()` runs SQL for that intent. `leader()`, `lastOver()` and the query for the match row produce a `fact`, for example "Rune Frost is the top wicket taker with 3 wickets."
- `answerQuestion()` asks the model to reword the fact under a 1500 ms limit (`withinDeadline()`, `PHRASE_DEADLINE_MS`). If it is late, fails or is rejected, the SQL sentence is the answer. The reply is always `grounded: true` for supported questions because the facts come from SQL. A refusal is `grounded: false`.
- If the data does not exist ("No wickets yet."), the fact has no vocabulary and the model is skipped.

**C. Chat moderation, `server/moderation.js`.**

- `isAbusive()` first checks the blocklist (English and Hindi words, plus Devanagari). If it matches, the message is blocked with no AI call.
- Otherwise it asks the model for the single label `ABUSE` or `SAFE`. Only an exact `ABUSE` blocks. If the model fails, the blocklist result stands (message allowed). The model can only add blocks, never remove one.

### The check itself, `grounded()` in `server/grounding.js`

Read this function line by line. It rejects the reply unless all of these hold:

1. Only letters, digits, spaces and `, . ! /` appear. No quotes, symbols or formatting.
2. Every name in the fact appears whole, exactly once and in the same order. A reply that swaps batter and bowler fails.
3. The numbers in the reply equal the numbers in the fact, in order. "Invented 3 wickets" or "spelled out as three" fails.
4. Every word is in the fact, in a small list of connecting words (`common`), or in the `vocabulary` for that fact. A made-up word fails. A word starting with a capital letter in the middle of a sentence fails.

`rephrase()` wraps this. It calls the model (`generate` from `server/ai.js`), runs `grounded()`, and returns `null` on failure so the caller uses its own text. `readLine()` in `server/ai.js` also drops replies that are over 200 characters, have line breaks or look like reasoning ("thinking", "analysis").

### Keeping the AI cheap and safe to fail

`server/ai.js` (`createLLM()` and `modelGate()`):

- Every attempt is counted in the `ai_usage` table before it is sent (`reserve()`), including retries and timeouts. This is the daily budget.
- Per-minute limits, a circuit breaker per model (5 failures, 30 s open, one trial) and a 429 pause that respects `Retry-After`.
- The API key goes in a header and errors are not logged with their content.
- `LLM_PROVIDER=none` turns it all off and everything still works.

### Things to be honest about

- The check proves names, numbers, order and words. It does not prove meaning in every case. That is why the vocabulary is small and why a failed check falls back to our own sentence.
- On 23 Dec Gemma often returned 503 or timed out. The app handled it: Flash-Lite for highlight balls, templates for the rest, and no delay to the feed.

---

## 3. What breaks first at 100,000 fans?

**Short version.** I think the database and the single process break before anything else, and the first problem is not the one SPEC.md section 11 guesses. **This is reasoning from reading the code. It was not tested. The only load test is 50 clients.**

### Ranked, with the code behind each

1. **Every fan asks the database after every ball.** `client/src/useMatchState.js` calls `GET /api/matches/:id/state` on every `ball` message (`matchState()` in `server/routes/matches.js`, a query with several sub-selects). One ball per 3 seconds and 100,000 fans is about 33,000 requests per second. `server/db.js` creates a default `pg` pool (10 connections). Fix: put batters and bowler into the `ball` message, or cache `/state` per match for a few seconds.

2. **Reconnect storm.** After a deploy or crash every socket reconnects together. Each one runs `replay()` in `server/hub.js` plus a match lookup, and they all queue behind 10 connections. Fixes: keep recent balls in memory, add random delay in the client's `backoff()`, cap connections per instance.

3. **Fan-out on one thread.** `broadcast()` loops over the room, and each socket's `send` calls `JSON.stringify`. One ball means about 100,000 stringify calls per message, three or four messages per ball. Fix: serialize once and send the same string.

4. **One process holds all the sockets.** More than one instance is not safe today: each instance would start its own simulator (double the balls), have its own rooms (fans on instance B would not see balls generated on A), and keep its own rate-limit counters. Fix: Redis pub/sub (G1, not built), one simulator owner, shared limits, connection caps per instance.

5. **Chat.** Every message is sent to every socket. A user can send 5 per 10 seconds, so a busy room multiplies. Fix: batch or sample for large rooms.

6. **AI budgets.** Ask is limited per IP, but a crowd would use up the daily Flash-Lite budget. Then Ask uses SQL sentences and moderation uses the blocklist only. This degrades quality, not availability.

### About the SPEC.md answer

SPEC.md section 11 says "write load on `balls`". In this code each match inserts one ball every 3 seconds, so writes are tiny. I would say reads and fan-out are the real pressure. SPEC.md's other fixes (Redis pub/sub across instances, per-instance connection caps, batched replay, the `(match_id, seq)` index) are still sensible. The index already exists as the unique key on `balls`. Redis is not built.

### What was actually measured

Live load test, 50 clients, two runs on 23 Dec (timing = POST `/simulate` to the slowest of 50 sockets receiving that ball, HTTP round trip included):

| Run | p50 ms | p95 ms | max ms | Missing, duplicate, out of order |
|---|---|---|---|---|
| 1 | 116.4 | 195.3 | 1118.3 | none |
| 2 | 94.1 | 146.3 | 165.3 | none |

Replay of 5 reconnected clients: 211.0 ms (run 1) and 219.4 ms (run 2). Run 1's max was above the script's 1000 ms limit. Be ready to say so. Nothing here extrapolates to 100,000 fans.

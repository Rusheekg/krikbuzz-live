# Architecture

Krikbuzz Live is one Node process (Express + `ws`) backed by one PostgreSQL database. The same process runs the HTTP API, the WebSocket hub, the ball simulator and the commentary workers, and serves the built React client. This file describes what the code does today. [SPEC.md](SPEC.md) is the contract.

## Diagram

```mermaid
flowchart TB
  subgraph Browser["Browser (React + Vite, mobile-first)"]
    UI["Match screen: feed, predictions, leaderboard, chat, Ask (typed or voice)"]
    Stream["useMatchStream: tracks last seq, reconnects with since=seq"]
  end

  subgraph Node["One Node process"]
    API["Express routes: auth, matches, predictions, chat, ask, summary, push, simulate"]
    Hub["hub.js: rooms, replay, buffer, dedupe, 15s heartbeat"]
    Sim["sim.js: tick every 2.8s, one transaction per ball"]
    Score["score.js: pure rules, no DB or network"]
    Comm["commentary.js: 4 workers, 200 waiting"]
    Ground["grounding.js: name, number, vocabulary checks"]
    AI["ai.js: Gemini API, quotas, breakers"]
    Sum["summary.js: innings facts in SQL, cached reword"]
    Ask["ask.js: keyword matcher or LLM type, SQL, facts"]
    Mod["moderation.js: blocklist, then LLM"]
  end

  DB[("PostgreSQL 16")]
  Redis[("Redis pub/sub")]
  Google["Google Gemini API: Gemma 4 and Flash-Lite"]

  UI -->|"REST JSON, Bearer token"| API
  Stream <-->|"WebSocket /ws?matchId&since"| Hub
  API --> DB
  Sim -->|"BEGIN, lock match row, insert ball, update match, score over, COMMIT"| DB
  Sim -->|"after commit"| Hub
  Sim -->|"after commit"| Comm
  Sim --> Score
  Comm --> Ground --> AI
  Ask --> Ground
  Ask -->|"classify if no regex match"| AI
  Ask --> DB
  API --> Ask
  API -->|"GET /summary"| Sum --> DB
  Sum --> Ground
  API --> Mod --> AI
  AI --> Google
  AI -->|"daily usage count"| DB
  Comm -->|"one line per ball"| DB
  Comm -->|"commentary message"| Hub
  Hub -->|"replay query"| DB
  Hub <-.->|"optional (REDIS_URL), not enabled on the live site"| Redis
```

Request path summary:
- **Rate limits:** `limit()` in `server/http.js` is per process and per client IP: signup 20 a minute, login, Ask and push 10 a minute. Chat is 5 per 10 s per user. Responses are gzipped (`compression`). Files under `/assets` are sent with `public, max-age=31536000, immutable`; `index.html`, `sw.js` and the manifest use `no-cache` so a deploy shows on the next open.

- **A ball:** timer or `POST /simulate` calls `tick()` in `server/sim.js`. The transaction locks the `matches` row, inserts the ball, updates the match, locks open predictions when an over starts, and scores the over if it just ended. Only after `COMMIT` does it broadcast `ball`, `over_scored`, `leaderboard` and `match_end`, and queue commentary.
- **Innings summary:** `GET /api/matches/:id/summary` (`server/summary.js`) finds the latest finished innings (an earlier `(cycle, innings)`, or the current one at intermission), and computes score, top scorer, best bowler and biggest over in one SQL statement. The one-sentence score line is optionally reworded by Flash-Lite through `rephrase()` with a 1.5 s deadline; highlights are always template text. The result, including a template after an AI miss, is cached in memory per match, cycle and innings, so an innings makes at most one AI call (resets on restart). Nothing is stored in the database and no WebSocket message is sent; the client card refetches when the innings, cycle or status in `/state` changes.
- **Commentary:** a worker builds a fact from the ball row, asks a model to rephrase it, checks the answer and writes exactly one line to `balls.commentary`. Then it broadcasts `commentary`.
- **A fan:** loads the page, calls REST for the match list, balls, state, leaderboard, chat and prediction target, and opens one WebSocket. The home list has no socket: it refetches the match list every 10 s while open.

`POST /api/matches/:id/simulate` (admin only) runs the same `tick()` as the timer with `manual: true`. It generates one delivery now, broadcasts it and returns it. The timer keeps running. In intermission it returns 409.

## Data model

Created by `server/migrations/001_init.sql`, `002_non_striker.sql`, `003_hybrid_ai.sql` and `004_push.sql`. The runner (`migrate()` in `server/db.js`) takes an advisory lock, tracks applied files in `schema_migrations` and applies new ones in name order.

| Table | Key columns | Notes |
|---|---|---|
| `users` | `id uuid`, `email` unique, `name`, `password_hash`, `role` fan or admin | bcrypt hash. Two accounts are seeded from env. |
| `teams` | `id`, `name` | `tigers`, `lions`. |
| `players` | `id` (`tigers-1`...), `team_id`, `name`, `role` | 11 fictional players per team. The id number is the batting order and the bowler rotation. |
| `matches` | `id`, `status` live or intermission, `cycle`, `innings`, `batting_team_id`, `bowling_team_id`, `over_no`, `ball_in_over`, `runs`, `wickets`, `legal_balls`, `target`, `striker_id`, `non_striker_id`, `bowler_id`, `next_seq`, `updated_at` | Current state of each match. One row, `demo`. This row is what restart recovery reads. `next_seq` never resets. |
| `balls` | `match_id`, `cycle`, `seq`, `innings`, `over_no`, `ball_in_over`, `batter_id`, `bowler_id`, `batting_team_id`, `batter_runs`, `extra_type`, `extra_runs`, `is_wicket`, `legal`, `score_after`, `wickets_after`, `overs_after`, `commentary`, `commentary_source`, `commentary_model`, `created_at` | Unique on `(match_id, seq)`. Commentary columns are null until the line is written. |
| `predictions` | `match_id`, `cycle`, `user_id`, `innings`, `over_no`, `bucket`, `status` open, locked or scored, `actual_runs`, `points`, `scored_at` | Unique on `(match_id, cycle, user_id, innings, over_no)`. |
| `chat_messages` | `match_id`, `user_id`, `text`, `created_at` | |
| `ai_usage` | `(day, model)` primary key, `llm_calls` | One counter per model per UTC day. |
| `push_subscriptions` | `endpoint` primary key, `user_id` (cascade delete), `p256dh`, `auth`, `created_at`, `last_sent_at` | Web Push subscriptions, one row per device. `last_sent_at` is the 5-minute cooldown claim. Index on `user_id`. |
| `schema_migrations` | `name` | Migration bookkeeping. |

Indexes: the unique key on `balls (match_id, seq)` serves replay and paging. Also `balls (match_id, cycle, innings, over_no)`, `predictions (match_id, cycle, over_no)`, `predictions (match_id, cycle, user_id)` and `chat_messages (match_id, created_at)`.

Rules worth knowing: only legal balls (not a wide or no-ball) count toward the 6-ball over. Buckets are `0-5`, `6-10` and `11+` runs in the over, including extras. Points are 10 for the exact bucket, 3 for a neighbour, 0 otherwise (`server/score.js`). The leaderboard sums points for the match's current cycle only.

## Reconnect replay

The client remembers the highest `seq` it has seen and reconnects with `/ws?matchId=demo&since=<seq>`. In `subscribe()` (`server/hub.js`) the server:

1. Validates the query with zod. Unknown `matchId`, a non-integer `since` or extra parameters close the socket with code 1008.
2. Adds the socket to the match room first, with a `buffer` switched on. Live messages that arrive during replay are held.
3. Reads up to 1000 rows with `seq > since` in order (`replay()`), sends each as a `ball` message and checks each one is exactly the previous plus one. A hole sends `error replay_gap` and closes the socket.
4. If more than 1000 rows were missing, it sends `{"type":"replay_truncated","next_since":N}` and closes with 1000. The client pages `GET /balls` and reconnects (`pageThrough()` in `client/src/useMatchStream.js`).
5. Otherwise it turns the buffer off and passes the held messages through `deliver()`, which drops any ball with `seq <= cursor`.

`deliver()` also puts live balls back in order. Separate database connections can report commits out of order, so a ball with a gap before it waits in `pending` until the earlier `seq` has gone out. Non-ball events (`commentary`, `over_scored`, `leaderboard`, `match_end`) are tied to a ball `seq` and sent after that ball. The client reducer (`client/src/feed.js`) is a second guard and keeps one row per `seq`. Replayed rows have no commentary, so the client reads the recent window over REST and merges it by `seq` (`resyncBalls()`).

Test coverage in `tests/ws.test.js`: reconnect after missed balls, commits on both sides of the replay snapshot, a hole in history, truncation above 1000, ordering of delayed commits and heartbeat cleanup.

## Offline scorecard (PWA)

The client is an installable app (`manifest.webmanifest`, icons, `public/sw.js`). The service worker caches only the app shell: the page (network first, so a deploy shows on the next open) and hashed `/assets/*`. It ignores `/api`, `/ws`, other origins and non-GET requests, so auth, chat, Ask and predictions are never cached. The Home screen saves the last public `/api/matches` reply in `localStorage` (`krikbuzz.lastScores`); when a load or refresh fails it shows that list with "Offline, last updated <time>" and an Offline pill instead of Live. The next good refresh clears the label. Live streaming and reconnect replay are unchanged. The match centre does the same: it saves the last `/state` per match (`krikbuzz.lastState.<id>`) and, if a reload fails offline, shows score, overs, target, batters and bowler with the same label, with no socket or polling. Limits: offline covers only matches already opened on this device (a match never opened has nothing saved), the data can be old, and there is no feed, chat, predictions or Ask offline. The offline match page reuses the Home match card so it looks the same, but is always labelled Offline and never Live.

## Push notifications (optional)

Logged-in users get a **Notify me** button (top bar) when the server has `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT`; with any of them unset the button is hidden and the push routes answer 404. Generate keys with `npx web-push generate-vapid-keys`. The permission prompt appears only on tap. A push goes out on a wicket, an innings end or the match end, to each user at most once every 5 minutes (`push_subscriptions.last_sent_at`, claimed in one SQL statement). Sending starts after the ball is broadcast and is never awaited, so a slow push service cannot delay the feed. Subscriptions are stored in Postgres (migration `004_push.sql`); only https endpoints on fcm.googleapis.com, *.push.services.mozilla.com, *.push.apple.com and *.notify.windows.com are accepted, and a 404 or 410 from the push service deletes the row. Turning it off or logging out removes this device's row and browser subscription. The existing service worker handles `push` and `notificationclick`; its caching rules are unchanged. Payloads carry only a title, short score text with the batting team's name (and the winner on a result) and the match link. Limits: on iPhone push works only for the app added to the Home Screen (iOS 16.4+), not in Safari tabs; delivery depends on the browser's push service and is not guaranteed; the 5-minute cooldown means a second wicket soon after the first sends nothing.

## Voice Ask

Voice is a client-only input and output around the same `POST /ask`. `client/src/useVoice.js` wraps the browser's speech recognition (`en-IN`, one utterance, interim results) and `speechSynthesis`. Each tap makes a new recognition object after detaching and aborting the old one. The hook shows "Starting mic" until the browser's `audiostart` (a 5-second limit if it never comes), then starts the 8-second limit. A session ends on a final result, 1.5 seconds without new words, the browser's end or error, the stop button or a timer. It then either submits the last words once or shows why there are none. Each ending goes through one `end()` that ignores any recognition no longer current, so nothing is sent twice. A session that ends within 2 seconds with nothing and no permission error is retried once. `?voicedebug=1` lists event names, error codes and times (never transcripts). On iOS `speechSynthesis` is never called, because repeat recognition failed on a real iPhone when answers were read aloud; the suspected audio-session conflict is not confirmed. In the installed iPhone app a second voice question may still hear nothing; this is a known limit, and the keyboard mic is the fallback. `Ask.jsx` puts the transcript in the question box and submits it, and reads the answer only for the newest voice question while the Ask tab is open. The server sees ordinary text and never audio, so the grounding rules below apply unchanged. Helmet sends no `Permissions-Policy`, so nothing blocks the microphone (checked by `tests/health.test.js`).

## How the AI is kept from inventing stats

The model never decides a fact. Code does, and the model may only reword it.

1. **Code writes the fact.** Commentary: `delivery()` in `server/commentary.js` builds a sentence from the stored ball row, for example "Arin Vale picks up 2 runs from Rune Frost." Ask: `compute()` in `server/ask.js` runs SQL and builds the sentence from the result. For phrasing, the model is sent only that sentence.
2. **The model's reply is checked** by `grounded()` in `server/grounding.js`. It rejects the reply unless:
   - it only has letters, digits, spaces and `, . ! /`;
   - every name from the fact appears whole, exactly once, in the same order (a swap that credits the bowler with the shot fails);
   - the numbers in the reply equal the numbers in the fact, in order;
   - every word is in the fact, a short list of connecting words, or the vocabulary list for that kind of ball or intent.
3. **Commentary has one more check.** `hasOutcome()` requires wicket words on a wicket, the extra type on a wide or no-ball, and dot-ball wording on a ball with no runs.
4. **Anything that fails is replaced.** Commentary falls back to a template line. Ask returns its own SQL sentence. Both are built from the same facts, so the fallback is also correct.
5. **Ask refuses off-topic questions.** `matchIntent()` removes filler words, maps synonyms and reduces the question (English, Roman-letter Hinglish or a few Telugu phrases) to key words that must equal one of fourteen intents' word sets. `match_status` reads the stored match row and `matchResult()` from `score.js`: it reports a result, a chase (score, target, runs needed, balls left) or "No winner yet", and never predicts; "who will win" is refused before the model is asked. Only if it finds none, `classify()` first refuses anything naming a player or using words for predictions, opinions, other overs or unsupported statistics, then sends the question (up to 200 characters) to Flash-Lite, which must reply with exactly one of those fourteen names or `NONE` (it is told the question may be English, Hinglish or Hindi with speech-to-text mistakes). The name only picks which SQL runs; the reply is never shown. `NONE`, any other text, an error, a timeout or a spent limit returns "I can't answer that from the match data." plus a list of what can be asked, with `grounded:false`, and logs a fixed reason code, never the question. A model misled by the question could at worst pick the wrong one of the fourteen, giving a true but irrelevant answer.
6. **Ask has a time limit.** Classification gets 4000 ms and phrasing 1500 ms (`withinDeadline()`). Late classification refuses; late phrasing returns the SQL sentence. The request timeout (`LLM_TIMEOUT_MS`) can still end a classification call sooner. A classified question can use two Flash-Lite calls.
7. **Moderation can only add blocks.** `isAbusive()` checks the blocklist first. The LLM is asked only if the blocklist did not match, and only the label `ABUSE` counts. A failed or invalid LLM reply leaves the blocklist result.

What this does not prove: it checks names, numbers, order and vocabulary, not meaning in general. Facts that carry no vocabulary list (for example "No wickets yet.") skip the model entirely.

## Commentary routing and fallback

`enqueueCommentary` (`createCommentaryQueue()` in `server/commentary.js`) runs after commit, so the feed is never delayed by AI.

**Order for each ball:** Gemma 26B (`LLM_MODEL`), then Gemma 31B (`gemma-4-31b-it`, fixed in code), then Flash-Lite (`LLM_SECONDARY_MODEL`), then a template. Each model is tried at most once. The next one is tried on any miss: a skipped attempt, timeout, HTTP error (503 included, never retried) or a line that fails the checks.

- **Queue:** four workers and up to 200 waiting balls. Beyond that, or with nobody connected to the match, the ball gets a template immediately. On startup `recoverCommentary()` fills any ball left without a line with a template and never overwrites an existing line.
- **Freshness:** a model request starts only while someone is connected and the ball is under 10 seconds old. Late results are discarded and the template is used.
- **Timeout:** each commentary request gets `LLM_TIMEOUT_MS` (2000 ms if unset, 4000 in `.env.example`), cut short by the 10-second window. A Gemma attempt on a wicket, four or six also tries to leave time for a later model.
- **Template:** `template()` picks one of five lines by `seq`, so the fallback text varies.

### Rate limits and daily budgets (`server/ai.js`)

| Model | Per rolling 60 s | Per UTC day | Settings |
|---|---|---|---|
| Gemma 26B | up to 24 | up to 10,000 | `LLM_RPM`, `LLM_DAILY_BUDGET_REQUESTS` |
| Gemma 31B (separate counters) | up to 24 | up to 10,000 | same two settings |
| Flash-Lite (shared with Ask and moderation) | up to 12, ordinary commentary at most 8 | up to 450 | `LLM_SECONDARY_RPM`, `LLM_SECONDARY_DAILY_BUDGET`, `LLM_SECONDARY_RESERVED` |

- The settings can lower these caps but not raise them. A missing or non-positive RPM or budget disables the model.
- If no WebSocket client is connected to a match, its commentary uses the template and makes no model call or `ai_usage` reservation; this is checked again just before reserving. Flash-Lite commentary is also limited to `LLM_SECONDARY_COMMENTARY_RPM` (default 2) calls per rolling minute, with one slot kept for wickets, fours and sixes, so Ask and moderation keep quota.
- With `LLM_SECONDARY_RESERVED=100` and a budget of 450, commentary stops once Flash-Lite has 350 calls that day. The last quarter of that allowance (88) is kept for wickets, fours and sixes, so ordinary commentary stops at 262.
- Every request sent counts, including failures and timeouts. It is counted in `ai_usage` before it is sent. A limit never causes a wait: the ball moves on to the next option.
- **Breaker:** one per model. Five consecutive failed requests (timeout, HTTP error or unusable response) open it for 30 s, then one trial request is allowed. A line rejected by the grounding checks does not count. An HTTP 429 pauses only that model for `Retry-After`, default 60 s.
- The per-minute windows and breakers are in process memory. The daily counts are in the database.

### Storage and logging

- **Stored result:** exactly one line per ball with `commentary_source` (`llm` or `template`) and `commentary_model` (null for templates). The write only succeeds while `commentary IS NULL`. The client labels `llm` lines "AI".
- **Logging:** about a minute after the first event in a window, success counts by model and misses by model and reason are logged. The first miss of each kind also logs immediately. Prompts, responses and keys are not logged.

On 23 Dec, Gemma often returned 503 or timed out, so templates and Flash-Lite covered many balls. The queue and breaker are designed for that, and the feed was not affected. Live, AI-written lines covered 49 of 156 balls on 24 Dec and 90 of 127 on 25 Dec.

## Trade-offs

| Choice | Why | Cost |
|---|---|---|
| One process, in-memory hub (Redis optional) | Simple, and replay from the database makes reconnects safe. | Without `REDIS_URL` no horizontal scaling. With it (G1, built and tested locally, not enabled on the live site) `broadcast()` publishes to channel `krikbuzz:events` and each instance's subscriber calls the local delivery, so `seq` ordering, buffering and dedupe in `deliver()` are unchanged; a failed publish falls back to local delivery; a reconnect closes sockets with 1012 so clients replay from the database. `RUN_SIMULATOR=0` keeps one simulator owner. Rooms, rate-limit counters, the AI per-minute window and breakers are per process. |
| Broadcast only after commit | A fan can never see a ball that was rolled back. | A crash between `COMMIT` and broadcast loses the live push. Replay on reconnect heals it. |
| Seq from a locked `matches` row | Gap-free, ordered, restart-safe. | Writes for one match are serialized. That is fine at one ball per 2.8 s. |
| Ball outcome from a hash of `cycle:next_seq` | A restart resumes exactly. | The demo is deterministic, not random. |
| Scoring inside the ball's transaction | Idempotent. Predictions and the ball move together. | The ball transaction does a little more work at over end. |
| Template fallback for all AI | Works with the provider off. | Many lines are templates when the provider fails. |
| Fixed Ask intents | Every answer is traceable to SQL. | Narrow. Free wording needs the provider, else it is refused. |
| Strict vocabulary check | Blocks invented words and numbers. | Rejects some valid model lines, so more fallbacks. |
| Client refetches `/state` after each ball | Simple and always correct. | One REST call per fan per ball (see the next section). |
| `node --check` as CI lint | No extra dependency. | Syntax only. |

## What would break first at 100,000 fans

**This is reasoning from reading the code. It has not been tested.** The only load test is 50 WebSocket clients (see the README). Latest run, 26 Dec against Railway after G1, G2, PWA and push, 20 balls: slowest-client delay p50 93.2 ms, p95 128.1 ms, max 216.0 ms; 5 reconnected clients replayed in 346.6 ms; no missing, duplicate or out-of-order balls. Gitleaks v8.30.1 over 58 commits up to b6e4407: no leaks. Screen-reader behaviour has not been tested.

1. **Database reads from the client's `/state` refetch.** `useMatchState` calls `GET /state` after every `ball` message. At one ball per 2.8 s, 100,000 fans would send roughly 36,000 requests per second, each running a query with several sub-selects. The default `pg` pool holds 10 connections. I expect this to fail before the sockets do. Fix: send the batters and bowler in the `ball` message or cache `/state` for a few seconds per match.
2. **Reconnect storm.** After a restart or deploy every fan reconnects at once and each connection runs `replay()`, a joined query with a sub-select, plus a match lookup. With 10 pooled connections these queue. Fixes: cache recent balls in memory, add jittered client backoff, cap connections.
3. **Fan-out CPU.** `broadcast()` loops over every socket and each socket runs `JSON.stringify` per message, so every ball costs about 100,000 serializations on one thread, times at least two messages per ball (the ball and its commentary). Fix: serialize once per message.
4. **One process holds every socket.** Memory per socket, the 15 s ping loop and the single event loop all grow with fans. The Redis bus (G1) shares live events between instances and `RUN_SIMULATOR` picks one simulator owner. Still not shared: rate-limit counters (per instance, so limits multiply with instances), the AI per-minute window and breakers, and the AI commentary viewer check, which only sees local sockets.
5. **Chat.** Every message goes to every socket. The per-user limit is 5 per 10 s, so a busy room multiplies fan-out. Fixes: batch chat sends or sample for large rooms.
6. **AI quotas.** Ask is limited to 10 per minute per IP, but 100,000 fans would exhaust the daily Flash-Lite budget quickly. The app then returns SQL template answers and blocklist-only moderation, which still work, with less polish.

Writes to `balls` are not the problem in this design: one insert per 2.8 s per match. SPEC.md section 11 names write load on `balls` as a concern. From the code I rank reads and fan-out higher, and the 100,000-fan ordering above is my own reasoning, not a measurement.

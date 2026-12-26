# Krikbuzz Live

A real-time cricket match centre with AI. A simulator plays an endless demo match (`demo`, Tigers v Lions, fictional players), targeting one ball every 2.8 seconds. Fans watch the scoreboard and ball-by-ball feed, predict the runs in the next over, chat, and ask questions about the match. Round 2 build, solo.

**Live:** https://krikbuzz-live-production-0f2e9dd9.up.railway.app

Stack: Node 22 (ESM), Express, `ws`, PostgreSQL 16, React + Vite (plain CSS). One Node process serves the API, the WebSocket hub, the simulator and the built client. Design details are in [ARCHITECTURE.md](ARCHITECTURE.md). Deployment is in [docs/deploy-railway.md](docs/deploy-railway.md). Railway is the live site. The contract is [SPEC.md](SPEC.md).

## Test logins

| Role | Email | Password |
|---|---|---|
| Fan (public demo account) | `demo@krikbuzz.test` | `DemoFan123` |
| Admin (the only role that can call simulate) | `admin@krikbuzz.test` | Not published for security. It is seeded from environment variables. |

The fan account is deliberately public. Anyone can also sign up from the app. Signup always creates a `fan`.

For a local install the two accounts are created by `npm run db:migrate` from `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`, `SEED_FAN_EMAIL` and `SEED_FAN_PASSWORD`. `.env.example` has the emails `admin@example.test` and `fan@example.test` and empty passwords. You choose the passwords (8+ characters, a letter and a digit). They are only used when the account does not exist yet.

## Run it locally

Needs Node 22.12 or newer and a local PostgreSQL 16.

```bash
createdb -U postgres krikbuzz        # once, or create the database in pgAdmin
cp .env.example .env                 # then edit .env, see below
npm ci
npm ci --prefix client
npm run db:migrate                   # schema, teams, players, demo match, two seed accounts
npm run build                        # builds client/dist, which Express serves
npm start                            # http://localhost:3000
```

For client development run `npm start` and, in another terminal, `npm run dev --prefix client`. Vite serves on http://localhost:5173 and proxies `/api` and `/ws` to port 3000.

### `.env.example`

Copy it to `.env`. `.env` is git-ignored and must never be committed. The server loads it through `server/env.js`. Variables already set in the shell win over the file. Edit at least these:

| Variable | What to do |
|---|---|
| `DATABASE_URL` | Point at your local database. The example is `postgres://postgres:dev@localhost:5432/krikbuzz`. |
| `JWT_SECRET` | Replace `change-me`. The server refuses to start with an empty value or `change-me`. |
| `SEED_ADMIN_PASSWORD`, `SEED_FAN_PASSWORD` | Set both before the first `npm run db:migrate`. |
| `LLM_PROVIDER` | Leave as `none` to run without AI. Set `google` or `gemini` plus `LLM_API_KEY` to turn it on. The other `LLM_*` values are rate and budget limits. A model whose RPM or daily budget is missing or not positive is disabled. |
| `REDIS_URL`, `RUN_SIMULATOR` | Optional. `REDIS_URL` turns on cross-instance fan-out. `RUN_SIMULATOR=0` stops this instance's simulator (default on). |
| `CORS_ORIGIN` | Exact origins, comma separated. In production they must be HTTPS and no wildcards are allowed. |
| `TRUST_PROXY_HOPS` | `0` locally. `1` only behind Railway's or Render's edge. Any other value is rejected. |
| `CLIENT_IP_HEADER` | Optional. `x-real-ip` (default, Railway) or `cf-connecting-ip` (Render). Read only when `TRUST_PROXY_HOPS=1`. |
| `DATABASE_SSL`, `DATABASE_CA_CERT`, `DATABASE_POOL_MAX` | Optional, for Supabase. Unset keeps the default behaviour. See [docs/deploy-render.md](docs/deploy-render.md): Render with Supabase was a one-off trial and is suspended. |

With `LLM_PROVIDER=none` everything still works: commentary uses templates, Ask answers come from SQL (unusual wording is refused) and chat moderation uses the blocklist only.

### Live commentary (M6a)

The simulator schedules each ball from the previous tick's start. If a tick takes 2.8 seconds or longer, it waits a full interval before starting another. Ticks never overlap or catch up in bursts. The 20-second intermission is unchanged.

After broadcast, four workers process commentary independently of the feed. A connected room gets one attempt with Gemma 26B per fresh ball. A failure, timeout, invalid line, quota limit or open breaker sends that ball directly to 31B. Neither model retries a 503. If both Gemmas miss, any fresh ball can try Flash-Lite once. A match with no connected viewer never calls a model or reserves quota: it gets the template at once, so the 500-a-day Flash-Lite allowance is spent only while fans are watching. Flash-Lite commentary is capped at 2 calls a minute. Empty rooms, overflow beyond 200 waiting balls, stale jobs and unusable responses get templates. Results expire ten seconds after the ball. The share of AI-written lines varies and can fall very low when free provider limits are used up or providers fail.

| Setting | Example | Effect |
|---|---:|---|
| `LLM_RPM` | 24 | Separate rolling 60-second limits for 26B and 31B, capped at 24 each |
| `LLM_DAILY_BUDGET_REQUESTS` | 10000 | Separate UTC daily budgets, capped at 10,000 per Gemma model |
| `LLM_SECONDARY_RPM` | 12 | Shared rolling 60-second limit, capped at 12. Ordinary commentary can use at most 8 |
| `LLM_SECONDARY_COMMENTARY_RPM` | 2 | Flash-Lite commentary calls per rolling minute (the default is 2; the live site sets 6). One slot is kept for wickets, fours and sixes, so Ask and moderation keep the rest of the quota |
| `LLM_SECONDARY_DAILY_BUDGET` | 450 | Flash-Lite UTC daily budget, capped at 450 |
| `LLM_SECONDARY_RESERVED` | 100 | Final Flash-Lite calls reserved for Ask and moderation |
| `LLM_TIMEOUT_MS` | 4000 | Per request for commentary and Ask. Defaults to 2000 in code; the live site sets 6000. Ask refuses if classification takes over 4000 ms (the request timeout can end it sooner), returns its SQL answer if phrasing does, and moderation has a separate 2000 ms limit |

Every outgoing attempt counts, including failures and timeouts. Limits never cause a wait. Wickets, fours, sixes, Ask and moderation share the 12-attempt limit without using the eight ordinary slots. Of 450 daily calls, 100 are reserved for Ask and moderation. Ordinary commentary stops at 262 total calls, leaving the last 88 commentary calls for wickets, fours and sixes. Five consecutive failures open that model's breaker for 30 seconds before a single trial. A 429 pauses that model for `Retry-After` or 60 seconds by default.

Each active minute, `Commentary counts` reports `model/success` for fresh, grounded lines and `model/reason` for misses. The first miss per model and reason also logs immediately. Look for `empty_room`, `stale`, `queue_full` or `startup_recovery` for queue decisions, `breaker_open` or `probe_pending` for breakers, and `disabled`, `missing_key`, `missing_model`, `invalid_timeout`, `admission_error` or `routing_error` for configuration and processing problems.

### Voice Ask

On the Ask tab, press the mic and ask out loud. A new voice question clears the old one. Words appear in the box as you speak and are sent like a typed question. It shows "Starting mic…" until the browser has the microphone, then "Listening…". Listening stops 8 seconds after that, or 1.5 seconds after you stop talking, and the words are sent once. A session that ends within 2 seconds with nothing is retried once; with nothing heard it says so. Add `?voicedebug=1` to the URL to see event names, error codes and times under the box (no transcripts). Except on iOS, the answer to a voice question is read aloud, and **Stop reading** ends it. No server, contract or package changes.

Browser limits:

- Recognition needs `SpeechRecognition` or `webkitSpeechRecognition`: Chrome, Edge and Safari have it, Firefox does not, and the button is hidden there.
- It needs HTTPS (or `localhost`) and microphone permission.
- Chrome sends the audio to Google for recognition, so it needs a network connection. This app never receives the audio. Some Chromium browsers show the button but fail with an error.
- Safari needs Siri or Dictation enabled.
- In the iPhone installed app (Home Screen) a second voice question may hear nothing; closing and reopening the app or using the keyboard mic works around it. On iPhone and iPad answers are never read aloud. On a real iPhone only the first voice question worked while they were; this fix has not yet been retested on a device. The keyboard mic (dictation) is the fallback.
- Recognition can mishear names. The heard text is shown in the box so it can be corrected and resent.
- Screen reader users may hear the answer twice: once announced, once read aloud.

### Offline scorecard (PWA)

The client is an installable app (`manifest.webmanifest`, icons, `public/sw.js`). The service worker caches only the app shell: the page (network first, so a deploy shows on the next open) and hashed `/assets/*`. It ignores `/api`, `/ws`, other origins and non-GET requests, so auth, chat, Ask and predictions are never cached. The Home screen saves the last public `/api/matches` reply in `localStorage` (`krikbuzz.lastScores`); when a load or refresh fails it shows that list with "Offline, last updated <time>" and an Offline pill instead of Live. The next good refresh clears the label. Live streaming and reconnect replay are unchanged. The match centre does the same: it saves the last `/state` per match (`krikbuzz.lastState.<id>`) and, if a reload fails offline, shows score, overs, target, batters and bowler with the same label, with no socket or polling. Limits: offline covers only matches already opened on this device (a match never opened has nothing saved), the data can be old, and there is no feed, chat, predictions or Ask offline. The offline match page reuses the Home match card so it looks the same, but is always labelled Offline and never Live.

### Push notifications (optional)

Logged-in users get a **Notify me** button (top bar) when the server has `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT`; with any of them unset the button is hidden and the push routes answer 404. Generate keys with `npx web-push generate-vapid-keys`. The permission prompt appears only on tap. A push goes out on a wicket, an innings end or the match end, to each user at most once every 5 minutes (`push_subscriptions.last_sent_at`, claimed in one SQL statement). Sending starts after the ball is broadcast and is never awaited, so a slow push service cannot delay the feed. Subscriptions are stored in Postgres (migration `004_push.sql`); only https endpoints on fcm.googleapis.com, *.push.services.mozilla.com, *.push.apple.com and *.notify.windows.com are accepted, and a 404 or 410 from the push service deletes the row. Turning it off or logging out removes this device's row and browser subscription. The existing service worker handles `push` and `notificationclick`; its caching rules are unchanged. Payloads carry only a title, short score text with the batting team's name (and the winner on a result) and the match link. Limits: on iPhone push works only for the app added to the Home Screen (iOS 16.4+), not in Safari tabs; delivery depends on the browser's push service and is not guaranteed; the 5-minute cooldown means a second wicket soon after the first sends nothing.

### Simulate endpoint

`POST /api/matches/:id/simulate` (admin only) generates one delivery immediately through the same transaction the background simulator uses, broadcasts it and returns it. The background simulator keeps running. During the 20-second intermission it returns 409 `{"error":"intermission"}`.

## Tests

```bash
npm test                  # server: Vitest + supertest, needs PostgreSQL and JWT_SECRET
npm run test:client       # client: Vitest + Testing Library (jsdom)
npm run build             # client production build
```

The server suite creates a throwaway schema (`db_test_<uuid>`) in the database from `DATABASE_URL` and drops it afterwards, so it does not touch the demo match. Vitest forces `LLM_PROVIDER=none` for these tests. CI (`.github/workflows/ci.yml`) runs on every push with PostgreSQL 16: a `node --check` syntax pass over every `.js` file, both test suites and the client build.

Run on 26 Dec 2026 (LLM provider mocked or off, speech API mocked, no real LLM calls): **282 server tests (13 files) and 99 client tests (13 files) passed, and the client build passed.**

### Load test

```bash
BASE_URL=https://<host> SEED_ADMIN_EMAIL=<admin email> SEED_ADMIN_PASSWORD=<admin password> npm run loadtest
```

`BASE_URL` defaults to `http://localhost:3000`. The script (`scripts/loadtest.js`) does this:

1. Logs in as the seed admin and reads `latest_seq` from `/state`.
2. Opens 50 WebSocket clients on the `demo` match at that seq.
3. Twenty times: waits 300 ms, calls `POST /simulate`, then waits until all 50 clients have received that ball's `seq`. The recorded time is from just before the POST was sent to the moment the slowest of the 50 clients received the ball. It therefore includes the HTTP round trip, the database transaction, the broadcast and WebSocket delivery. Only `ball` messages are measured. On a 409 intermission it retries every second for up to 35 s.
4. Closes 5 clients, waits for the next background tick, reconnects those 5 with their old `seq` and checks that all 50 clients hold that ball within 3 s. It prints this replay time.
5. Reports p50, p95 and max over the 20 timings, plus missing, duplicate and out-of-order seqs. A missing seq is any seq from the start to the end that some client never received. An order error is a `ball` whose `seq` is not the previous one plus one.

It exits with code 1 if anything failed, there were not exactly 20 timings, the max is above 1000 ms, any seq is missing, duplicated or out of order, or the replay took more than 1000 ms. It moves the demo forward by at least 20 deliveries, so only point it at a service you are happy to advance.

**Latest run against the live Railway site, 50 clients, 20 balls, 26 Dec (after G1, G2, PWA and push):** slowest-client delay p50 **93.2 ms**, p95 **128.1 ms**, max **216.0 ms**. No missing, duplicate or out-of-order balls. The 5 reconnected clients replayed in **346.6 ms**.

**Earlier runs, same setup:** on 26 Dec before those features p50 95.7 ms, p95 101.9 ms, max 106.0 ms, replay 198.8 ms. On 25 Dec (after commit `83b8fdf`) p50 88.9 ms, p95 108.3 ms, max 132.7 ms, replay 201.4 ms. On 23 Dec (ms):

| Run | p50 | p95 | max | Missing, duplicate or out-of-order seqs |
|---|---|---|---|---|
| 1 | 116.4 | 195.3 | 1118.3 | none |
| 2 | 94.1 | 146.3 | 165.3 | none |

Run 1's max is above the script's own 1000 ms limit, so by the script's rules run 1 would have exited with failure. Run 2 is within it. I do not know the cause of the slow delivery in run 1. The timing includes the network round trip from wherever the tester ran to Railway, so it is not pure server time.

Replay after reconnecting 5 clients (step 4 of the script), measured the same way: **run 1 211.0 ms, run 2 219.4 ms**. Both are inside the 1000 ms limit.

## Feature status

Checked against the code. "Done" means the code implements it and there is a test or a described mechanism. See the notes for caveats.

| Req | Requirement | Status | Notes |
|---|---|---|---|
| M1 | Auth and roles | Done | Signup (always `fan`), login, JWT with 12 h default expiry, bcrypt cost 10, `requireRole('admin')` on simulate. Login limited to 10/min and signup to 20/min per IP. Tests cover 401, 403, 400, 409 and both limits. |
| M2 | Live feed, seq, scoreboard, restart-safe | Done | `server/sim.js` and `server/score.js`. One transaction per ball. Each ball is drawn from a hash of `cycle:next_seq`, so a restart resumes exactly. |
| M3 | Fan-out within 1 s, replay in order, no duplicates | Done | `server/hub.js`: subscribe, buffer, replay, dedupe, 15 s heartbeat. Tests cover reconnect, overlap, ordering and truncation. Live load test on 26 Dec: max 216.0 ms. One earlier run on 23 Dec had a delivery at 1118.3 ms (see above). |
| M4 | Predictions, lock, idempotent scoring, leaderboard | Done | Lock check in a transaction plus a unique key. Scored inside the ball's own transaction. `over_scored` and `leaderboard` are broadcast after commit. |
| M5 | Chat, 5 per 10 s, moderation 422 | Done | Rate limit keyed on user and match. Blocklist (English and Hindi, including Devanagari) first, then optional LLM classification. |
| M6a | AI commentary | **PARTIAL** | Every ball gets a line, written off the live path. It is AI-written (labelled "AI" in the feed) when the free providers respond with a line that passes the checks, otherwise a template. Measured live: AI lines on 49 of 156 balls on 24 Dec and 90 of 127 on 25 Dec. |
| M6 | Grounded Ask with refusal | Done | Fourteen Ask intents, asked in English, Roman-letter Hinglish or a few Telugu phrases. A fixed keyword and synonym matcher runs first; otherwise the LLM may only name one of the fourteen or `NONE`. Anything else is refused. |
| M7 | Responsive UI, loading/empty/error states, keyboard and screen reader | Done in code | Mobile-first. Loading, empty and error states exist on the home list, match screen, feed, predictions, leaderboard, chat and Ask. ARIA tabs, a polite announcer for wickets, fours, sixes, over ends and results, `role="log"` chat. Axe contrast and accessibility checks passed at 360px during the redesign verification. The home list refreshes every 10 s and the announcer joins lines that arrive within 1 s (both covered by client tests). **Not tested with a real screen reader.** |
| G1 | Redis pub/sub | Built, tested locally, not enabled on the live site | Set `REDIS_URL` to share live events between instances. Unit tests use a fake Redis; the two-instance proof (`scripts/redis-proof.js`) needs a real Redis. See Scaling below. |
| G2 | Innings summary | Done | `GET /api/matches/:id/summary` returns the latest finished innings (team, score, one sentence, up to 3 highlights: top scorer, best bowler, biggest over) or `null`. Facts come from SQL on stored balls. With AI on, the sentence is reworded through the grounding check (1.5 s deadline) and cached per match, cycle and innings; `source` says `llm` or `template`. The match page shows a small card only when a summary exists. No database change. |
| Bonus | Voice "Ask the match" | Done in code | Mic button on the Ask tab, `en-IN`, answer read aloud (not on iOS) with a stop button. Tested with a mocked speech API. A first iPhone test found repeat questions failing; the fix is not yet retested on a device. See [Voice Ask](#voice-ask). |

### Verified checks

These were checked by the author outside the repo and are recorded here as reported:

- GitHub Actions CI passed on commit `48fd379`.
- Gitleaks v8.30.1 scanned 58 commits up to b6e4407 and found no leaks.
- On 23 Dec 2026, the live site passed the signed-out check in an incognito window and the demo fan login worked.
- The live health endpoint returned `{"status":"ok"}`.
- Axe accessibility and contrast checks passed at 360px width during the redesign verification.

Not verified: long-run uptime of the live site, and behaviour with a real screen reader (see Known limitations).

## Known limitations

- **Scaling with Redis (G1, not enabled on the live site).** With `REDIS_URL` set, every live event (ball, commentary, chat, over_scored, leaderboard, match_end) is published to Redis and each instance delivers it to its own sockets, so several instances can share one database. Run the simulator on exactly one of them (`RUN_SIMULATOR=0` on the others; it defaults to on). Without `REDIS_URL` nothing changes. If Redis drops, the server logs it once and delivers locally; when it returns, sockets are closed (1012) so clients resume from the database. Still per instance: HTTP rate-limit counters (a user can exceed chat/login limits by spreading requests), the AI per-minute window and breakers, and the AI commentary viewer check (`hasClients` sees only local sockets, so an instance with no viewers writes a template line even if another instance has viewers). Try it: `node --import ./server/env.js scripts/redis-proof.js`.
- **One process only (without Redis).** The hub rooms, the simulator loop, the commentary queue, the HTTP rate-limit counters, the per-minute AI request window and the AI circuit breakers are all in memory. Run one replica. A restart resets the counters and breakers. The daily AI budget is in the database (`ai_usage`) and survives restarts.
- **One match.** Only `demo` is seeded. A new match starts 20 s after one ends, and `seq` never resets.
- **Voice Ask depends on the browser** (see [Voice Ask](#voice-ask)).
- **AI availability.** At 2.8 seconds per ball, 10,000 attempts cover about 7 hours 47 minutes of continuous play per Gemma model. If both are unavailable, every fresh ball in a connected room can try Flash-Lite within its shared limits. Remaining balls get templates.
- **Ask is narrow.** Only fourteen question types are supported: top scorer, top wicket taker, score, run rate, overs bowled, required run rate, last over runs, last over bowler, last wicket, wickets fallen, match status (who won or is winning, never who will win), leaderboard leader, who is batting and who is bowling. Natural English, Hinglish and a few Telugu wordings ("may I know the leaderboard", "score kya hai", "ippudu bowling evaru") are matched without AI; Devanagari Hindi and other wording go to Flash-Lite. A refusal lists what can be asked. Other wording is classified by Flash-Lite, so it is refused when the provider is off, failing, slow or out of quota; the server log then says why (`ask classification failed: <reason>`, never the question). Questions naming a player or asking for predictions, opinions, other overs or unsupported statistics are refused without the model. Classification can be wrong, and a classified question can use two calls from the shared quota.
- **Moderation falls back to the blocklist.** If the LLM is off, slow or failing, only listed words are blocked.
- **No password reset or email verification.** Signup is limited to 20 per minute per IP, with no email check, so throwaway accounts are still possible.
- **Auth token in `localStorage`** (key `krikbuzz.auth`), as the SPEC requires.
- **CI lint is a syntax check** (`node --check`), not a style linter.
- **Load test scope.** 50 WebSocket clients and 20 admin-triggered balls. It does not test REST traffic, chat or predictions under load. The timing includes the HTTP round trip, so it is not pure broadcast latency.
- **No screen reader testing.** The announcer, ARIA tabs and `role="log"` chat are covered by Testing Library and axe checks only. Real NVDA, JAWS or VoiceOver behaviour is unknown.
- **Home list is polled.** It refetches `/api/matches` every 10 s while open, so a card can lag the match centre by up to that long. There is no push for the list.
- **Replay above 1000 missed balls** closes the socket after `replay_truncated`. The client then pages through REST and reconnects.

## AI usage log

**Who did what.** Rusheek designed the product decisions, reviewed every phase, ran the tests and load tests, deployed on Railway, verified the live link, and decided trade-offs such as hosting, commentary routing, bowler limits and design direction.

| Tool | Used for |
|---|---|
| Claude chat | Planning, prompts, deployment guidance and live checks. |
| Codex | Backend, commentary routing, backup model, rate limits, tests, load testing and security checks. |
| Claude Code | Frontend, "AI" commentary label, tests, UX, accessibility and docs. |
| Muse | Review: checked phases and live behaviour and gave feedback. |

**Models the running app calls (Google Gemini API, only when `LLM_PROVIDER` is `google` or `gemini`):**

- `gemma-4-26b-a4b-it`: primary model for commentary.
- `gemma-4-31b-it`: backup for every ball when 26B cannot provide a grounded line.
- `gemini-3.5-flash-lite`: Ask classification and phrasing, chat moderation and commentary fallback for all deliveries.

Commentary and Ask may only rephrase facts the code computed. Names, numbers and wording are checked before anything is shown, and a template or SQL answer is used otherwise. See [ARCHITECTURE.md](ARCHITECTURE.md).

# Krikbuzz Live: Roadmap v2

Round 2 · Full Stack Developer · Solo
Deadline: Sat 26 Dec 2026 (we target this date only). Submit with buffer, not at 11:59 PM.
Live link must work in an incognito window and stay up until 31 Jan 2027.

Changes from v1: deadline moved to 26 Dec, hosting set to always-on, full match-cycle data model, transactional simulator, AI fallback and quota guard, rewritten Ask design, security and CI added, status-code contract, leaderboard and prediction messages, and a stricter schedule. Workflow (Claude Code and Codex split) and bonus scoring are unchanged and still open for your confirmation.

---

## 1. What we are building

A real-time cricket match centre with AI.

- Web client (mobile-first): live scoreboard, ball-by-ball feed, predictions, leaderboard, fan chat, "Ask the match" box.
- API: auth, matches, balls, predictions, leaderboard, chat, ask, simulate.
- WebSocket hub that fans every ball out to every connected fan within 1 second, with replay on reconnect.
- Ball simulator that runs an always-live demo match (id `demo`), targeting one ball every 2.8 seconds, in two-innings T20 cycles that never stop.
- Persistent storage: users, players, matches, balls, predictions, chat.
- LLM for commentary, classifying free-worded Ask questions, phrasing SQL-backed Ask answers and classifying chat after the blocklist. All three work without a provider.

---

## 2. Tools

| Purpose | Tool | Notes |
|---|---|---|
| Build, backend | Codex (terminal) | Scaffold, DB, simulator, auth, WebSocket, AI backend, backend tests |
| Build, frontend | Claude Code (terminal) | Frontend, mobile UX, accessibility, README, ARCHITECTURE.md, walkthrough prep |
| Prompt drafting | Browser Claude | Writes and revises prompts only |
| Review gates | Meta AI Muse | Reviews each gate as tester, fan, new user, admin, abusive user, interviewer and company reviewer |
| Version control | Git and GitHub (public repo) | `.gitignore` committed first; commit and push daily; no secrets in history |
| Runtime | Node.js >=22.12.0 | CI uses Node 22 |
| Database | PostgreSQL 16 | Native Windows installation locally, Railway in production |
| Local DB | Windows PostgreSQL service | See section 12 |
| Backend libs | express, ws, pg, bcryptjs, jsonwebtoken, zod, helmet, cors, express-rate-limit, compression | |
| Frontend | React + Vite, plain CSS | Mobile-first |
| Tests | Vitest + supertest (backend), Vitest + Testing Library (frontend) | |
| Load test | Node script with `ws`, 50 clients | `scripts/loadtest.js`, no extra install |
| Security | Helmet, CORS allowlist, JSON body limit, JWT expiry, gitleaks for secret-history scan | |
| CI | GitHub Actions: install, lint, test on every push | |
| LLM | Google Gemini API, behind one wrapper (`server/ai.js`) | Gemma 4 26B A4B, Gemma 4 31B and Gemini 3.5 Flash-Lite with deterministic fallback |
| Hosting | Railway: always-on web service plus Railway PostgreSQL | Backup: Render paid tier. Never Render free for the final link |
| Live check | Incognito window and curl | Run before submit |

Language decision: **JavaScript (ESM)**. Request and response shapes are defined once in `server/schemas.js` with zod, and the frontend uses the same field names. This avoids a TypeScript migration midway. Do not switch languages after Phase 1.

---

## 3. Architecture

### 3.1 Component view

```
          Browser (mobile-first React app, served by the same service)
            │  HTTPS: REST JSON, Bearer token
            │  WebSocket: /ws?matchId=<id>&since=<seq>
            ▼
┌──────────────────────────────────────────────────────────────────┐
│ Node service (Express + ws), one process                         │
│                                                                  │
│  Middleware: helmet · cors allowlist · json 10kb · auth (JWT)    │
│              zod validation · express-rate-limit                 │
│                                                                  │
│  routes/ ──► services/ ──► db (pg, transactions)                 │
│   auth       predictions    ▲                                    │
│   matches    chat           │                                    │
│   balls      ask            │                                    │
│   simulate   leaderboard    │                                    │
│                             │                                    │
│  simulator ── one tx per ball: lock match row, insert ball,      │
│     │          update match state, commit                        │
│     ├──► hub.broadcast(ball)           (after commit)            │
│     └──► commentary queue ──► commentary.js worker               │
│                                 ├─ ai.js (timeouts and breakers) │
│                                 ├─ per-model quota guard         │
│                                 └─ fallback template on any miss │
│                                                                  │
│  hub.js: per-match rooms, subscribe-buffer-replay-dedupe,        │
│          heartbeat ping 15s, dead-socket cleanup                 │
│                                                                  │
│  Ask: matcher (LLM type if no match) ──► SQL ──► computed facts   │
│        ──► LLM phrasing (optional) ──► number/name check         │
│        ──► template answer or refusal                            │
└──────────────────────────────────────────────────────────────────┘
                          │
                          ▼
                   PostgreSQL (Railway)
```

### 3.2 Event flow

1. **Simulator tick (target 2.8 s).** Schedule from each tick start, never overlap ticks and wait a full interval after an overrun instead of catching up. In one transaction: lock the `matches` row (`SELECT ... FOR UPDATE`), compute the next delivery from match state, insert the `balls` row with `seq = next_seq`, update the match state (score snapshot, over, wickets, target, `next_seq + 1`), commit. Only after commit, call `hub.broadcast`, which sends the ball and the new scoreboard. Only after commit, queue commentary.
2. **Restart recovery.** On boot, load each `matches` row (cycle, innings, over, wickets, target, `next_seq`, striker, non-striker and bowler) and resume. `seq` never resets.
3. **Commentary (async).** After commit and ball broadcast, four workers handle up to 200 waiting balls without delaying the feed. Use the routing and limits in section 5.1. Use a deterministic template for overflow, stale jobs, empty rooms and any ball without a usable model response. Write exactly one line, its source and the optional model name together, then broadcast `commentary` with that seq. On startup, fill missing lines with templates without replacing existing lines.
4. **Reconnect.** Client connects with `since=<last seq>`. Server validates params, subscribes to the room and buffers live messages, replays `balls WHERE seq > since ORDER BY seq LIMIT 1000`, then flushes the buffer skipping any `seq` already sent. If more than 1000 are missing, the server sends `{"type":"replay_truncated","next_since":N}` and the client calls the REST balls endpoint to page through the rest.
5. **Over completes.** In the transaction that stores the sixth legal ball or the delivery ending the innings, mark only the over's `locked` predictions `scored`. Set `actual_runs`, `points` and `scored_at`. At innings end also settle predictions for overs that never started. After commit broadcast `over_scored` for the played over and `leaderboard`.
6. **Prediction request.** One transaction: lock the match row, check the target over has not started and the cycle matches, insert with status `open`. The unique key `(match_id, cycle, user_id, innings, over_no)` is the final guard against double predictions.
7. **Chat.** Auth (fan or admin), then rate limit (5 messages per 10 s per user per match), then async moderation. Immediately reject whole-word English or common Hindi blocklist matches. Otherwise request LLM classification. If unavailable, invalid or failed, the blocklist result stands. Abuse returns 422 without storage or broadcast. Success inserts and broadcasts `chat`.
8. **Ask.** Intent matcher maps the question (English or Hinglish) to a supported intent; if it finds none, the LLM may name one (section 5.2). Code runs SQL and computes the answer. The LLM may only rephrase the computed facts. Every number and name in its text must exist in the computed facts, or the template answer is used. If phrasing has not finished within 1500 ms, the template answer is returned. Unsupported questions get a refusal.
9. **Heartbeat.** Server pings every 15 s and terminates sockets with no pong by the next interval. Dead sockets are removed from the room on close.

### 3.3 Repo layout

```
krikbuzz-live/
├── .gitignore              # first commit: node_modules, .env, dist, *.log
├── .env.example
├── .github/workflows/ci.yml
├── server/
│   ├── index.js            # HTTP + WS + simulator start
│   ├── app.js              # express app (exported for tests)
│   ├── db.js               # pg pool, migration runner
│   ├── schemas.js          # zod schemas = the contract
│   ├── migrations/001_init.sql
│   ├── seed/players.js     # fictional demo players for both teams
│   ├── auth.js             # signup, login, JWT, role middleware
│   ├── routes/
│   │   ├── matches.js      # matches, balls, simulate
│   │   ├── predictions.js  # predictions, leaderboard
│   │   ├── chat.js
│   │   └── ask.js
│   ├── sim.js              # simulator + match state
│   ├── score.js            # PURE: legal balls, overs, run rate, buckets, points
│   ├── hub.js              # WebSocket rooms, replay, heartbeat
│   ├── ai.js               # Google API wrapper, per-model limits and breakers
│   ├── commentary.js       # post-commit workers and templates
│   ├── grounding.js        # shared name, number and vocabulary checks
│   ├── ask.js              # intents, SQL, computed answers, checks
│   ├── moderation.js       # blocklist then LLM classification
│   └── ratelimit.js
├── client/                 # React + Vite
├── tests/                  # contract, unit, ws, ask grounding
├── scripts/loadtest.js
├── README.md
└── ARCHITECTURE.md
```

`score.js` has no DB or network calls, so scoring and over logic can be unit tested directly.

---

## 4. Data model

```sql
users         (id uuid pk, email text unique, name text, password_hash text,
               role text check (role in ('fan','admin')), created_at timestamptz)

teams         (id text pk, name text)                      -- two teams, seeded
players       (id text pk, team_id text fk, name text, role text)  -- fictional names, seeded

matches       (id text pk,                                  -- 'demo' seeded
               status text check (status in ('live','intermission')),
               cycle int not null,                          -- +1 each new simulated match
               batting_team_id text fk, bowling_team_id text fk,
               innings int check (innings in (1,2)),
               over_no int, ball_in_over int,               -- legal balls in current over (0-5)
               runs int, wickets int, legal_balls int,
               target int null,                             -- innings 2 only
               striker_id text fk, non_striker_id text fk, bowler_id text fk,
               next_seq bigint not null,                    -- never resets
               updated_at timestamptz)

balls         (id bigserial pk, match_id text fk, cycle int, seq bigint,
               innings int, over_no int, ball_in_over int,
               batter_id text fk, bowler_id text fk, batting_team_id text fk,
               batter_runs int, extra_type text null,       -- null|wide|noball|bye|legbye
               extra_runs int, is_wicket bool, legal bool,
               score_after int, wickets_after int, overs_after text,
               commentary text null, commentary_source text null, -- llm|template
               commentary_model text null,                  -- model used for a grounded line
               created_at timestamptz,
               unique (match_id, seq))

predictions   (id bigserial pk, match_id text fk, cycle int, user_id uuid fk,
               innings int, over_no int, bucket text check (bucket in ('0-5','6-10','11+')),
               status text check (status in ('open','locked','scored')),
               actual_runs int null, points int null, scored_at timestamptz null,
               created_at timestamptz,
               unique (match_id, cycle, user_id, innings, over_no))

chat_messages (id bigserial pk, match_id text fk, user_id uuid fk, text text, created_at timestamptz)

ai_usage      (day date, model text, llm_calls int, primary key (day, model))
```

Indexes:
- `balls (match_id, seq)`
- `balls (match_id, cycle, innings, over_no)`
- `predictions (match_id, cycle, over_no)`
- `predictions (match_id, cycle, user_id)` for leaderboard
- `chat_messages (match_id, created_at)`

---

## 5. Rules

- **Legal ball:** not a wide and not a no-ball. Only legal balls count toward overs.
- **Over:** 6 legal balls. `over_no` starts at 1.
- **Bowling rotation:** At most four overs per bowler per innings, never consecutive. Players 8 through 11 rotate through over 16, then all-rounders 6 and 7 alternate. Derive the bowler from the over on every tick, including the next delivery of a legacy fifth over. Preserve historical deliveries.
- **Runs per ball:** `batter_runs + extra_runs`.
- **Scoreboard:** runs, wickets, overs as `overs.balls` (e.g. `12.4`), run rate `runs * 6 / legal_balls`.
- **Innings 1 end:** 10 wickets, or 20 overs complete.
- **Innings 2 end:** target reached, 10 wickets, or 20 overs complete. Required run rate is `(target - runs) * 6 / balls_left`.
- **Match end:** after innings 2, status becomes `intermission` for 20 s (broadcast `match_end` with the winner), then a new cycle starts with `cycle + 1` and `innings = 1`. Only two teams exist. The team that chased in the previous cycle bats first in the new cycle. `seq` keeps counting.
- **Prediction target:** the first over of the current innings with no stored delivery. Its status is `open` until its first delivery is inserted, including a wide or no-ball, then `locked`.
- **Buckets:** `0-5`, `6-10`, `11+` (runs scored in that over, including extras).
- **Points:** exact bucket 10. Neighbouring bucket 3. Otherwise 0.
- **Innings ending mid-over:** score the partial over using all runs made in it, including extras. Predictions for overs in that innings that never start become `scored` with 0 points, `actual_runs` null and `scored_at` set.
- **Adjacency:** `0-5` ↔ `6-10` ↔ `11+`.
- **Leaderboard:** sum of `points` per user for the current cycle of the match, with ties ordered by name.
- **Simulator delivery mix:** weighted runs (0 to 6), occasional wide or no-ball (not legal), wicket roughly 5% of balls. Deterministic seed per cycle so a restart resumes exactly.
- **Demo players:** fictional names only. Do not use real player names or real-team data.

### 5.1 AI settings and grounding

M6a uses the Google Gemini API with `LLM_PROVIDER=google` or `gemini`. Use `none` to disable calls. Send `LLM_API_KEY` privately in the API key header and never log it. Set `thinkingLevel` to `minimal` and `includeThoughts` to false. This disables thinking for [Gemma 4](https://gemma.ai/deployment/gemini-api/#thinking) and selects the lowest level for [Gemini 3.5 Flash-Lite](https://ai.google.dev/gemini-api/docs/thinking#thinking-levels). Keep output short and discard reasoning.

| Model | Uses | Rolling minute | UTC day |
|---|---|---|---|
| `LLM_MODEL=gemma-4-26b-a4b-it` | Primary commentary | `LLM_RPM` | `LLM_DAILY_BUDGET_REQUESTS` |
| `gemma-4-31b-it` | Backup for any primary miss | `LLM_RPM` independently | `LLM_DAILY_BUDGET_REQUESTS` independently |
| `LLM_SECONDARY_MODEL=gemini-3.5-flash-lite` | Ask, moderation and commentary fallback for any fresh ball | `LLM_SECONDARY_RPM` total, at most 8 ordinary commentary attempts per rolling 60 seconds | `LLM_SECONDARY_DAILY_BUDGET` total, final `LLM_SECONDARY_RESERVED` calls for Ask and moderation only |

- Count every attempt before sending in `ai_usage` by model and UTC day, including retries, failures and timeouts. Enforce rolling limits across matches. A missing or nonpositive budget or RPM disables that model.
- Cap each Gemma independently at 24 attempts per rolling 60 seconds and 10,000 per UTC day, and Flash-Lite at 12 and 450 respectively. Lower configured limits apply immediately. Never wait for quota. Of the 12 shared Flash-Lite attempts per rolling 60 seconds, at most 8 may be ordinary commentary. Wickets, fours, sixes, Ask and moderation count only toward the shared minute limit. Reserve the final 100 of 450 daily attempts for Ask and moderation and the last quarter (rounded up) of the remaining commentary allowance for wickets, fours and sixes. Neither Gemma has a highlight reservation. Use consistent participant order per outcome, supply permitted vocabulary, and check the outcome as well as names, numbers and vocabulary.
- Count successful fresh, grounded commentary lines by model. Count misses by model and reason, naming each skip cause separately, including unsuccessful attempts before fallback. Log the first of each miss pair per minute and summarize successes and misses after each active minute. Exclude prompts, responses, credentials and user data.
- Start commentary requests only while a client is connected to the match and the ball is under 10 seconds old. Try 26B on every eligible ball, then 31B only if 26B fails, times out, is blocked or fails grounding. Never retry the same model, including on HTTP 503. Recheck freshness, room, breaker and limits before every attempt.
- If neither Gemma supplies a usable line, try Flash-Lite once for any eligible ball, including ordinary deliveries. Use a template whenever Flash-Lite cannot provide a valid line. Discard stale results.
- Use `LLM_TIMEOUT_MS` per request (default 2000 ms) for commentary and Ask. Cap commentary requests at the remaining ten-second freshness window. On wickets, fours and sixes leave up to three seconds for Flash-Lite (at most half the remaining time and at most one request timeout). Ask also has a fixed 1500 ms phrasing deadline: past it the SQL template answer is returned and the late reply is discarded. Ask classification has its own 4000 ms deadline: past it the question is refused. Moderation always checks the blocklist first, then gives Flash-Lite 2000 ms and keeps the blocklist result on failure.
- Each model has its own breaker. Five consecutive failed requests open it for 30 seconds. Allow one trial after that interval. Success resets the failure count and closes the breaker. A failed trial opens it again. HTTP 429 also pauses only that model for `Retry-After` (seconds or HTTP date), defaulting to 60 seconds.
- Both models may only rephrase a computed answer or ball fact. Reject invented names or numbers, missing facts and unrecognized vocabulary. Ask falls back to its SQL-derived answer. A question the matcher does not recognise goes to the provider only for classification (section 5.2).

### 5.2 Ask intents

Only these intents are supported. Use SQL for the requested match's current cycle. Report unavailable data explicitly when a supported statistic has no result.

| Intent | Facts |
|---|---|
| `top_scorer` | Most batter runs across both innings, excluding extras |
| `top_wicket_taker` | Most wicket deliveries by a bowler across both innings |
| `current_score` | Runs/wickets in the current innings |
| `run_rate` | Current innings runs per over to two decimal places |
| `overs_bowled` | Current innings legal balls as overs.balls |
| `required_run_rate` | Runs per over needed in an active chase, to two decimal places |
| `last_over_runs` | Most recently finished over, including extras and any innings-ending partial over |
| `leaderboard_leader` | First row of the current leaderboard |
| `who_is_batting` | Striker and non-striker while live |
| `current_bowler` | The match's current bowler while live |
| `last_over_bowler` | Bowler of the most recently finished over (same over as `last_over_runs`) |
| `last_wicket` | Batter dismissed by the most recent wicket delivery and its bowler |
| `wickets_fallen` | Wickets in the current innings; says so plainly when none have fallen |
| `match_status` | Match over: the result (winner and margin, or tie). Second innings: score, target, runs needed and balls left. First innings: "No winner yet" and the score. Never a prediction |

Break ties by name. The LLM receives only the computed fact for phrasing.

The intent matcher needs no LLM. It drops filler ("may I know", "can you tell me", "right now", "please"), maps English, Roman-letter Hinglish and Roman-letter Telugu key words to a canonical set (batsman, previous, standings, asking rate, "kitne", "kaun", "aakhri", "dala", "gira", "chahiye") and then requires that set to equal one intent's required words plus any of its optional ones. Any other word leaves it unmatched. Hindi in Devanagari goes to the classifier.

Only when it finds nothing, and the question is at most 200 characters, the LLM is asked to classify it as exactly one intent above or `NONE`. The question may be English, Hinglish or Hindi, with speech-to-text mistakes. Questions that name a player, or contain words for predictions or who will win ("kaun jeetega", "who will win"; "who is winning" and "kaun jeet raha hai" are `match_status`), opinions, numbered or other overs, or unsupported statistics (fours, sixes, economy, strike rate, weather and the like), are refused without asking:

- The question is untrusted text. Instructions inside it are ignored.
- The reply is accepted only if it is exactly one intent name. It selects the query and is never shown. The LLM supplies no facts or numbers.
- Questions about the future, weather, other matches, a particular over or player, or anything the intents cannot fully answer must be `NONE`.
- `NONE`, any other reply, a timeout (4000 ms), an error or a rate or budget limit gives the refusal.
- It uses the Ask limits, Flash-Lite quota and reserve in section 5.1. Every attempt is counted.
- A failed classification logs one fixed reason code (for example `timeout`, `rpm`, `429`, `budget`, `NONE`, `disabled`). The question, the reply, error text and secrets are never logged.

### 5.3 Voice Ask (bonus)

Client only, with no API change. A mic button next to the Ask box uses the browser `SpeechRecognition` / `webkitSpeechRecognition` API (`en-IN`). Interim words fill the question box (up to 200 characters) as they are spoken, and the transcript is submitted through the existing Ask flow. A new voice question clears the old question and answer and uses a new recognition object. The client shows "Starting mic" until the browser fires `audiostart` (a separate 5 second limit applies if it never does), then "Listening". Listening stops 8 seconds after `audiostart`, or 1.5 seconds after the last new words, and the words are submitted once. A session that ends within 2 seconds with no words and no permission error is retried once with a new recognition object. A session with no words never ends silently. With `?voicedebug=1` in the page URL the client shows event names, error codes and times under the box, never what was said.

- On iOS nothing is read aloud. Elsewhere only answers to voice questions are read aloud with `speechSynthesis`, with a button to stop. Leaving the Ask tab or asking again also stops it.
- Show and announce listening, permission denied, nothing heard and other errors.
- The button is hidden when the browser has no speech recognition. Typing is unchanged.
- The server must send no header or policy that blocks the microphone.

---

## 6. API contract

Every route uses `zod` validation. Bad input returns 400 with `{"error":"..."}`.

| Method | Path | Auth | Input | Success | Errors |
|---|---|---|---|---|---|
| GET | `/api/health` | none | | 200 `{"status":"ok"}` | |
| POST | `/api/auth/signup` | none | `{email,password,name}` | 201 `{"token","user"}` | 400 invalid, 409 email taken, 429 rate limit |
| POST | `/api/auth/login` | none | `{email,password}` | 200 `{"token","user"}` | 400 invalid, 401 bad credentials, 429 |
| GET | `/api/matches` | none | | 200 `{"matches":[...]}` | |
| GET | `/api/matches/:id/balls` | none | `?since=<seq>` (default 0), `limit` (max 500) | 200 `{"balls":[...],"next_since":N}` | 404 unknown match |
| WS | `/ws?matchId=<id>&since=<seq>` | none | | JSON messages (section 6.1) | closes 1008 on bad params |
| POST | `/api/matches/:id/predictions` | fan or admin | `{innings,over,bucket}` | 201 `{"prediction":{...}}` | 400 invalid, 401, 404, 409 locked or duplicate |
| GET | `/api/matches/:id/predictions` | fan or admin | | 200 `{"predictions":[{"id","cycle","innings","over_no","bucket","status","actual_runs","points","scored_at","created_at"}]}` (my predictions, current cycle, by innings then over) | 401, 404 |
| GET | `/api/matches/:id/prediction-target` | none | | 200 `{"target":{"cycle","innings","over"}}`, or `{"target":null}` during intermission or after over 20 has started | 404 |
| GET | `/api/matches/:id/state` | none | | 200 `{"state":{"status","cycle","innings","latest_seq","batters":[{"name","runs","balls","on_strike"}],"bowler":{"name","overs","runs","wickets"},"innings_scores":[{"innings","team_id","runs","wickets","overs"}]}}` | 400, 404 |
| GET | `/api/matches/:id/leaderboard` | none | | 200 `{"leaderboard":[{"name","points"}]}` | 404 |
| GET | `/api/matches/:id/chat` | none | | 200 `{"messages":[{"id","user","text","created_at"}]}` (last 50, oldest first, same fields as the `chat` WebSocket message) | 404 |
| POST | `/api/matches/:id/chat` | fan or admin | `{text}` | 201 `{"message":{...}}` | 400, 401, 404, 422 abuse, 429 rate limit |
| POST | `/api/matches/:id/ask` | none (IP rate limited) | `{question}` | 200 `{"answer":"...","grounded":true}` | 400, 404, 429 |
| POST | `/api/matches/:id/simulate` | admin only | | 200 `{"status":"generated","ball":{...}}` | 401, 403 non-admin, 404, 409 intermission |

Signup always creates a `fan` and ignores any supplied role. The seed creates one admin and one fan test account from `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`, `SEED_FAN_EMAIL` and `SEED_FAN_PASSWORD`. Keep real credentials in the environment.

During intermission, simulate returns 409 `{"error":"intermission"}`.

The two prediction 409s carry a machine-readable `code` beside `error`: `{"error":"Prediction locked","code":"locked"}` and `{"error":"Duplicate prediction","code":"duplicate"}`. The `error` text is unchanged.

`simulate` behaviour: generates one delivery immediately through the same transaction as the background simulator, broadcasts it, and returns it. The background simulator keeps running. Documented in README and ARCHITECTURE.md.

GET balls includes nullable `commentary`, `commentary_source` and `commentary_model` on each ball. All three are null while the async write is pending. The source is `llm` or `template`. New LLM lines store the model name. Templates and pre-migration lines have a null model. The WebSocket message stays unchanged.

`state` is additive and read-only, for the match screen hero. It reads one snapshot of the current cycle. `batters` are the striker then non-striker with runs and balls faced (wides are not balls faced) in the current innings, and `bowler` has the current bowler's legal-ball overs, runs conceded and wicket deliveries in that innings. During intermission `batters` is `[]` and `bowler` is null. `innings_scores` lists every innings of the cycle in order; while live, the current innings comes from the match row, even before its first ball. The client reloads it after live balls; the WebSocket message stays unchanged.

Ask refusal (200, `grounded:false`): `{"answer":"I can't answer that from the match data. You can ask about the top scorer, top wicket taker, score, run rate, overs bowled, required run rate, last over runs or bowler, last wicket, wickets fallen, who is batting or bowling, who is winning or won, or the leaderboard leader.","grounded":false}`. The shape is unchanged; the text lists what can be asked, and clients show it as sent.

### 6.1 WebSocket messages (server to client)

```json
{"type":"ball","seq":101,"cycle":2,"innings":1,"over_no":17,"ball_in_over":3,"batter":"...","bowler":"...","batter_runs":4,"extra_type":null,"extra_runs":0,"is_wicket":false,"legal":true,"scoreboard":{"runs":131,"wickets":2,"overs":"16.3","run_rate":8.02,"target":null,"required_rate":null}}
{"type":"commentary","seq":101,"text":"...","source":"llm"}
{"type":"over_scored","cycle":2,"innings":1,"over_no":17,"runs":14,"bucket":"11+"}
{"type":"leaderboard","cycle":2,"rows":[{"name":"...","points":30}]}
{"type":"chat","id":55,"user":"name","text":"...","created_at":"..."}
{"type":"match_end","cycle":2,"winner":"...","result":"..."}
{"type":"replay_truncated","next_since":1500}
{"type":"error","code":"..."}
```

### 6.2 Status and limit tests (must exist in the suite)

- 401 with no token on predictions, chat, simulate
- 403 on simulate for a fan token
- 409 on a second prediction for the same over
- 409 on a prediction after the over has started
- 422 on abusive chat, 429 on the 6th message within 10 s
- 429 on Ask above the IP limit
- 400 on bad bucket, bad email, short password
- WS close 1008 on unknown `matchId` and non-integer `since`

---

## 7. Requirements mapped to build

| Req | Requirement | Where | Points |
|---|---|---|---|
| M1 | Auth and roles (fan and admin on server, simulate admin only) | `auth.js` | Auth 10 |
| M2 | Live feed, seq, legal balls, scoreboard, run rate, restart-safe | `sim.js`, `score.js` | Live feed 12 |
| M3 | WS fan-out within 1 s, reconnect replay in order, no duplicates | `hub.js` | Realtime 20 |
| M4 | Predictions, lock, idempotent scoring, live leaderboard | `predictions.js`, `score.js` | Predictions 15 |
| M5 | Chat, rate limit 5 per 10 s, moderation 422 | `chat.js`, `ratelimit.js`, `moderation.js` | Fan chat 10 |
| M6 | Commentary off live path with fallback; grounded Ask with refusal | `ai.js`, `ask.js` | AI 18 |
| M7 | Responsive UI, loading, empty, error states, keyboard and screen reader | `client/` | |
| Eng | Contract tests, unit tests, CI, docs, commits, UX | `tests/`, README | Engineering 15 |
| Bonus | Voice "Ask the match" (section 5.3) | `client/` | +30 |
| Out of core | G1 Redis pub/sub and G2 innings summary | only after every mandatory gate is green | |

---

## 8. Security and quality baseline

- Helmet on; CORS allowlist for our origin and local dev only.
- JSON body limit 10 kb.
- JWT expiry 12 h. Secret from env, never committed.
- Passwords: minimum 8 characters with at least one letter and one digit. bcrypt cost 10.
- Rate limits: login 10 per minute per IP, signup 20 per minute per IP, Ask 10 per minute per IP, chat 5 per 10 s per user.
- `.gitignore` before the first commit. `.env.example` committed with dummy values.
- Secret-history check (gitleaks) before submit.
- CI runs install, lint, and tests on every push.
- Accessibility: labelled inputs, focus states, contrast checked, keyboard path through predictions and chat. The full ball feed is not a live region. A separate polite region announces only wickets, fours, sixes, over ends and match results, and never replayed history. Connection status changes and chat (`role="log"`) are polite live regions.
- While the feed cursor is behind the scoreboard snapshot, show loading in place of empty ball lists. Show an empty innings only when caught up with no deliveries in that innings.
- Client auth: the token and user are stored in `localStorage` (key `krikbuzz.auth`) so login survives a refresh, are never logged, and are removed on logout. A 401 on a call that sent a token clears them and opens the log in form without leaving or resetting the live match view.

---

## 9. Roadmap (26 Dec deadline)

| Phase | Dates | Work | Done when |
|---|---|---|---|
| 0. Setup | Tue 22 | Repo with `.gitignore` and first commit, folders, `.env.example`, Postgres in Docker, blank app on Railway | Live URL returns `{"status":"ok"}` |
| 1. Data and simulator | Tue 22 to Wed 23 | Migrations and seed, transactional simulator, restart recovery, `score.js` unit tests | Balls average 2.8 s apart, survive a restart, seq continues |
| 2. Auth and contract | Wed 23 | Signup, login, roles, all REST routes, status-code tests | Contract suite green |
| 3. Realtime | Thu 24 | Hub rooms, replay, buffered dedupe, heartbeat, dead-socket cleanup, `replay_truncated` | Two tabs in sync; a tab closed for 30 s catches up in order |
| 4. Predictions, leaderboard, chat | Thu 24 to Fri 25 | Predictions lock and scoring, idempotent over scoring, leaderboard message, chat with rate limit and moderation | Race test passes; 6th message in 10 s gets 429 |
| 5. AI | Fri 25 | Commentary queue and fallback, quota guard, Ask intents and SQL, grounding check, refusal, LLM chat moderation | Top-scorer answer matches DB, off-topic question refused, blocklist works offline |
| 6. Frontend | Thu 24 to Sat 26 (parallel, Claude Code) | Scoreboard, feed, predictions, leaderboard, chat, Ask, states and accessibility | Full flow on a phone viewport in a fresh browser |
| 7. Hardening and docs | Fri 25 to Sat 26 morning | Load test (50 clients), CI green, gitleaks, README (setup, test logins, status, AI usage log), ARCHITECTURE.md, Railway and Render backup check | Load test passes on the live URL; CI green |
| 8. Freeze and submit | Fri 25 midnight IST freeze; submit Sat 26 by early afternoon | Incognito check, uptime check, form filled, submit with buffer | Submitted before 26 Dec evening |

- **Feature freeze:** Fri 25 Dec, midnight IST. Saturday is for hardening, docs and the walkthrough only.
- **Bonus and G1/G2:** only if every mandatory gate is green by Friday night.
- **Daily:** commit and push, deploy to Railway, and run the test suite before stopping.

---

## 10. Risks

| Risk | Mitigation |
|---|---|
| Railway or Render sleeping or limits | Always-on Railway as primary; Render paid as backup; check the live link before each gate |
| LLM quota or downtime | Deterministic commentary fallback; quota guard; Ask refuses rather than guesses |
| Reconnect gaps or duplicates | Subscribe, buffer, replay, dedupe; test that forces a disconnect |
| Prediction race (two requests at lock) | Lock check inside a transaction plus the unique constraint; race test |
| Secrets in history | `.gitignore` first; gitleaks before submit |
| Repo created too early or reused code | Repo created 22 Dec, after the 21 Dec rule; check the rules on code reuse |
| Scope creep | Bonus and G1/G2 only after the core is green |
| Deadline confusion | 26 Dec is the only target; 27 Dec on the dashboard is ignored |

---

## 11. Walkthrough prep

1. **Reconnecting fan gets missed balls.** The client sends its last `seq`. The server subscribes to the live room, buffers, replays rows with `seq > since` in order, flushes the buffer and skips already-sent `seq` values.
2. **Stopping the AI inventing stats.** Every fact comes from a SQL query computed in code. The LLM is only allowed to rephrase those facts, and every number or name in its text must match them. Otherwise we use the template or refuse.
3. **What breaks first at 100,000 fans.** One process holding every socket, and write load on `balls`. Answer: Redis pub/sub across instances (G1), per-instance connection caps, batched replay, indexes on `(match_id, seq)`.

---

## 12. Setup commands (run by us)

For local development, use native PostgreSQL 16 on Windows. Start the PostgreSQL
service and create the `krikbuzz` database if missing. Set `DATABASE_URL` in
`.env` to the local connection URL. This replaces Docker only for local development.
Production and CI remain unchanged.

```bash
node -v                                   # Node LTS installed on the laptop

mkdir krikbuzz-live && cd krikbuzz-live
git init -b main
printf "node_modules/\n.env\ndist/\n*.log\n" > .gitignore
git add .gitignore && git commit -m "chore: gitignore"
gh repo create krikbuzz-live --public --source=. --remote=origin --push
```

---

### 12.1 Railway readiness

See [Railway setup](docs/deploy-railway.md) for all variables. Use one always-on process.
`npm ci`, `npm run build`, pre-deploy `npm run db:migrate`, then `npm start` require no env file.
Set DATABASE_URL for storage and JWT_SECRET for startup. NODE_ENV=production requires host PORT
and exact HTTPS origins in CORS_ORIGIN including the live origin. Browser WebSockets use the
same list. TRUST_PROXY_HOPS defaults to 0. Set 1 only behind Railway's direct edge, using
X-Real-IP and ignoring incoming X-Forwarded-For. Other hop counts are invalid. CLIENT_IP_HEADER may
name `cf-connecting-ip` instead (Render). DATABASE_SSL (`verify` or `no-verify`), DATABASE_CA_CERT and
DATABASE_POOL_MAX are optional and unset by default. A second host is described in docs/deploy-render.md.
Keep both seed emails stable. Passwords are required only for missing accounts. Existing
accounts keep their hashes and roles.

Push CI uses PostgreSQL 16, syntax checks, both test suites and the client build with AI off.
`npm run loadtest` uses BASE_URL (default http://localhost:3000) and seed admin credentials.
Measure 20 spaced simulate requests to all 50 sockets by returned seq, retry intermissions,
then disconnect five through a background delivery and replay from their last seq. Report
p50, p95, max, missing and duplicate sequences. Fail on order errors, loss, duplicates or
delivery beyond 1000 ms.

## 13. Open decisions (only these remain)

1. Repo name and account: the proposed name is `krikbuzz-live` under your personal GitHub account.
2. Workflow split and bonus scoring: unchanged from v1, pending your confirmation.

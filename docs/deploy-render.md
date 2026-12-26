# Render deployment (second site, Supabase database)

**Status: Render with Supabase was deployed once as a trial on 26 Dec and then suspended. Railway is the live site.** Railway keeps working unchanged: every new variable below is optional and, when unset, the code behaves as before. What the trial did or did not confirm is not recorded here, so treat every item below marked untested as untested.

**Two deployments must never share one database.** Each runs its own simulator. Give Render its own Supabase project and keep Railway's PostgreSQL.

## Fixed settings

| Setting | Value |
|---|---|
| Service type | Web Service, runtime Node, instance type Free |
| Node version | 22.12.0 or newer (`engines` in `package.json`). Set `NODE_VERSION=22.12.0` |
| Build command | `npm ci && npm run build` |
| Start command | `npm run db:migrate && npm start` |
| Health check path | `/api/health` (HTTP 200 and `{"status":"ok"}`) |
| Port | Do not set `PORT`. Render supplies it and `server/index.js` reads it |
| Pre-deploy command | Not available on the free plan, so migrations and the seed run at the start of the start command. They take an advisory lock and only add what is missing, so repeats and overlapping deploys are safe |

`npm run build` installs the client's packages itself (with dev dependencies) and runs Vite. Express serves `client/dist`.

## Steps, in order

1. **Supabase project.** Create a new project. Note the database password. In the project, open Connect and copy the **Session pooler** connection string (host `aws-0-<region>.pooler.supabase.com`, port 5432, user `postgres.<project-ref>`). Do not use the direct connection: it is IPv6-only unless you buy the add-on. URL-encode any special character in the password. Remove `?sslmode=...` from the string if it has one.
2. **Render service.** New, Web Service, connect the GitHub repository, branch `main`, root directory empty, region close to the Supabase region. Choose a service name; the URL will be `https://<name>.onrender.com`. Enter the build command, start command and health check path from the table. Do not deploy yet if the form lets you add variables first.
3. **Environment variables** (below). Set `CORS_ORIGIN` to the exact `https://<name>.onrender.com` origin: no trailing slash, no path. If Render gave the service a different name (for example with a suffix), correct `CORS_ORIGIN` and redeploy.
4. **Deploy.** Watch the logs for the migration, then `Krikbuzz Live listening on port ...`.
5. **Check.** `GET https://<name>.onrender.com/api/health` returns 200. Open the site in a private window, log in as the fan and the admin, and confirm the feed advances (this proves the `/ws` upgrade). Ask a question twice from one device and then from a second network to confirm limits are per person (see Client IP below).
6. **Optional.** After both accounts exist you may delete the two seed password variables. Put them back if you ever rebuild an empty database.

## Environment variable names, in the order to set them

Values for the first four rows are fixed settings, not secrets. Everything else is yours.

| Name | Set to | Purpose |
|---|---|---|
| `NODE_VERSION` | `22.12.0` | Node version Render builds and runs with |
| `NODE_ENV` | `production` | Turns on HTTPS-only origins and the PORT requirement |
| `NPM_CONFIG_INCLUDE` | `dev` | Same as Railway: keeps dev dependencies available to the client build |
| `DATABASE_SSL` | `no-verify` (or `verify`) | Supabase requires TLS. See Database SSL below |
| `DATABASE_URL` | Supabase session pooler string | Runtime and migration connection |
| `DATABASE_POOL_MAX` | `5` | Keeps two overlapping instances inside the pooler's client limit |
| `DATABASE_CA_CERT` | PEM text (only with `DATABASE_SSL=verify`) | Supabase CA certificate |
| `JWT_SECRET` | random, 64 characters | Session signing. The server refuses `change-me` |
| `CORS_ORIGIN` | the `onrender.com` origin | HTTP and WebSocket origin allow list |
| `TRUST_PROXY_HOPS` | `1` | Trust Render's edge for the client address |
| `CLIENT_IP_HEADER` | `cf-connecting-ip` | Which header holds the client address |
| `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD` | yours | First creation only |
| `SEED_FAN_EMAIL`, `SEED_FAN_PASSWORD` | yours, different | First creation only |
| `JWT_EXPIRES_IN` | optional | Token lifetime |
| `LLM_PROVIDER`, `LLM_API_KEY`, `LLM_MODEL`, `LLM_RPM`, `LLM_DAILY_BUDGET_REQUESTS`, `LLM_SECONDARY_MODEL`, `LLM_SECONDARY_RPM`, `LLM_SECONDARY_DAILY_BUDGET`, `LLM_SECONDARY_RESERVED`, `LLM_TIMEOUT_MS` | optional | AI. Leave `LLM_PROVIDER=none` to run without it. The Railway site and this one use separate daily counters in their own databases, so they spend the provider's real quota twice |

## What was checked and what changed

- **Build and start:** the commands above use only existing scripts. `npm run build` and the test suites pass locally.
- **Migrations and seed:** `npm run db:migrate` runs `migrate()` then `seed()` in one process. The advisory lock inside a transaction works on the session pooler (a session-mode connection). It would not be relied on over the transaction pooler (port 6543), so do not use that one.
- **PORT:** unchanged. `server/index.js` reads `PORT`, and in production refuses to start without it.
- **Database SSL (code change):** `server/db.js` has a new `DATABASE_SSL` setting. Unset keeps today's behaviour (Railway). `no-verify` encrypts the connection but does not check the server certificate, which leaves room for a man-in-the-middle. `verify` checks it against `DATABASE_CA_CERT` (Supabase: Project Settings, Database, SSL Configuration, download the certificate and paste the PEM text; `\n` escapes are accepted). I did not test `verify` against Supabase. The URL must not contain `sslmode`: the driver would let it override this setting, so the app stops with an error instead.
- **Pool (code change):** `DATABASE_POOL_MAX` caps connections. The pool now logs and survives an error on an idle connection, which a pooler can cause; before, that would have ended the process.
- **Trust proxy and client IP (code change):** the app only trusted `X-Real-IP`, which Railway sends. Without a change, behind Render every visitor would look like the same address and the login and Ask limits (10 per minute per IP) would be shared by everyone. `CLIENT_IP_HEADER=cf-connecting-ip` makes the app read the header Render's Cloudflare edge sets and overwrites, with `TRUST_PROXY_HOPS=1`. Only `x-real-ip` (default) and `cf-connecting-ip` are accepted, and any caller-supplied `X-Forwarded-For` is still discarded. This relies on [Render's description](https://render.com/articles/host-pocketbase-on-render) that Cloudflare overwrites `CF-Connecting-IP`. I could not confirm it in Render's reference docs. Do not use it behind any extra proxy or CDN of your own.
- **WebSockets:** Render web services accept WebSocket upgrades on the same port. The hub listens on `/ws` and checks the browser `Origin` against `CORS_ORIGIN`, so a wrong origin gives 401. The 15-second heartbeat is already in place. Not tested on Render.
- **Health check:** `/api/health` does not touch the database, so a green check does not prove Supabase is reachable. Step 5 does.

## Risks

- **The free plan sleeps.** [Free web services stop after 15 minutes without inbound traffic](https://render.com/docs/deploys) and take about a minute to wake. The simulator lives inside the web process, so the match stops advancing while it sleeps and the "always live" demo is not true. An outside pinger on `/api/health` every 10 minutes keeps it awake (a free service running all month uses roughly the 750 free hours). Without it, expect a cold first load. Render may also restart free services at any time.
- **Deploy overlap.** Render starts the new instance before stopping the old one, so two simulators briefly run together. Ball writes lock the match row, so I expect no corruption, but I did not test overlap and a few balls may arrive close together.
- **Supabase free limits.** The session pooler allows a small number of clients. The pool cap of 5 is meant to keep two instances inside it. A paused or sleeping Supabase project (free projects pause after inactivity) will fail the start command until it is resumed.
- **Shared repository.** A push to `main` redeploys both sites if both auto-deploy. Turn off Render's auto-deploy if you want to control it.

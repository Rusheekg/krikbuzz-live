# Railway deployment

1. In a Railway project add PostgreSQL and one GitHub-backed web service from this repository. Use the repository root, Railpack, one replica and one region. Disable Serverless (app sleeping). Keep the deployment overlap at zero to avoid concurrent simulator loops.
2. In the web service settings under Networking, generate a Railway domain. Use the automatic port. Copy the HTTPS origin without a trailing slash. Do not expose a second path to the process that bypasses Railway's public edge.
3. Set the web service variables below. Use a reference to the database service's private DATABASE_URL. Replace placeholders and use separate random secrets. Keep credentials out of source control and logs. No .env file is needed.
4. Set the build command to `npm run build` (Railpack already runs `npm ci` before it) and add the variable `NPM_CONFIG_INCLUDE=dev` so npm keeps devDependencies even though production mode is on. The build script installs the client's packages itself and then runs Vite. Set the [pre-deploy command](https://docs.railway.com/deployments/pre-deploy-command) to `npm run db:migrate`, and the start command to `npm start`. Use `/api/health` as the health check. The build installs client dependencies and Express serves client/dist.
5. Deploy the staged changes. Confirm the health endpoint returns HTTP 200 and `{"status":"ok"}`. Open the root in a private window and check that the same-host /ws connection upgrades and the feed advances. Check both logins.
6. Keep seed emails unchanged across releases. Migration inserts only absent emails. Changing a password variable cannot rotate a stored password or change a role. You can remove each password from Railway after creation. Restore it if rebuilding an empty database.

### Required for Railway

| Variable | Purpose | Example format |
|---|---|---|
| NODE_ENV | Enable production checks (HTTPS-only CORS origins, PORT required) | `production` |
| NPM_CONFIG_INCLUDE | Build time. Keep devDependencies installed while NODE_ENV is production, so the client build tools are present | `dev` |
| PORT | Listening port supplied automatically by Railway | `<assigned-port>` |
| DATABASE_URL | Migration and runtime connection, adjust service name as needed | `${{Postgres.DATABASE_URL}}` |
| JWT_SECRET | Sign and verify sessions. The server refuses to start if it is empty or `change-me` | `<random-64-chars>` |
| CORS_ORIGIN | Exact HTTPS browser origins for HTTP and WebSocket, comma separated, no wildcards, no path or trailing slash. The current live origin is `https://krikbuzz-live-production-0f2e9dd9.up.railway.app` | `https://<service>.up.railway.app` |
| TRUST_PROXY_HOPS | Trust the direct Railway edge for IP limits | `1` |
| SEED_ADMIN_EMAIL | Identify admin | `<admin>@example.test` |
| SEED_ADMIN_PASSWORD | First creation only, at least eight characters with a letter and digit | `<random-alphanumeric-32-chars>` |
| SEED_FAN_EMAIL | Identify a distinct fan | `<fan>@example.test` |
| SEED_FAN_PASSWORD | First creation only, same password rules | `<different-random-alphanumeric-32-chars>` |

Railway describes [one public edge proxy](https://docs.railway.com/networking/edge-networking) and [X-Real-IP](https://docs.railway.com/networking/public-networking/specs-and-limits) for client IP. It gives no fixed X-Forwarded-For chain length. With one trusted hop the app replaces that chain with a single valid X-Real-IP, falling back to the socket address. Leave trust at 0 locally. Do not use this setup behind another CDN or with untrusted private callers able to set X-Real-IP.

### Optional

| Variable | Purpose | Example format |
|---|---|---|
| JWT_EXPIRES_IN | Token lifetime | `12h` |
| LLM_PROVIDER | Disable external calls or select google or gemini. AI is on only when this is `google` or `gemini` and `LLM_API_KEY` is set. A model whose RPM or daily budget variable is unset or not positive stays off | `none` |
| LLM_API_KEY | Provider credential for optional AI | `<private-provider-key>` |
| LLM_MODEL | Primary commentary model | `gemma-4-26b-a4b-it` |
| LLM_RPM | Primary requests per minute | `20` |
| LLM_DAILY_BUDGET_REQUESTS | Primary requests per UTC day | `1500` |
| LLM_SECONDARY_MODEL | Ask, moderation and fallback commentary | `gemini-3.5-flash-lite` |
| LLM_SECONDARY_COMMENTARY_RPM | Flash-Lite commentary calls per minute | `2` |
| LLM_SECONDARY_RPM | Shared attempts per rolling minute, at most 8 for ordinary commentary | `12` |
| LLM_SECONDARY_DAILY_BUDGET | Secondary requests per UTC day | `450` |
| LLM_SECONDARY_RESERVED | Daily requests kept for Ask and moderation | `100` |
| LLM_TIMEOUT_MS | Provider timeout in milliseconds | `2000` |
| BASE_URL | Load tester only, defaults to localhost port 3000 | `https://<service>.up.railway.app` |

For a local rehearsal use Node 22.12+ and an empty local PostgreSQL database. Set development mode, trust 0, the local origin and PORT=3000. Run the commands from step 4 in order. In another terminal run `npm run loadtest` with the original seed admin email and password. Only target a trusted service you intend to modify. The test advances the demo by 20 deliveries plus background ticks. Run `npm test` and `npm run test:client` after building.

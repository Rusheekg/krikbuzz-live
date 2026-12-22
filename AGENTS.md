# Agent instructions (Codex)

- Source of truth: SPEC.md. Follow its API contract, data model, rules and status codes exactly.
- Do only the phase named in the prompt. Do not start later phases or bonus features.
- If the spec and the prompt disagree, stop and report the conflict. Do not guess.
- Never commit .env or secrets. Use .env.example for new variables.
- Keep score.js free of DB and network code.
- Every change ships with tests. Run `npm test` before reporting done.
- Commit with a conventional message when the phase is done. Do not push.
- End your report with: files changed, how to run, test result, what is left.

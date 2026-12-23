# Agent instructions (Claude Code)

- Source of truth: SPEC.md. Follow its API contract, data model and rules exactly.
- Frontend work lives in client/. Do not change server/ unless the prompt says so.
- Do only the task named in the prompt. No bonus features.
- If the spec and the prompt disagree, stop and report the conflict.
- Never commit .env or secrets.
- Mobile-first. Every screen needs loading, empty and error states, and accessible labels.
- Run `npm test` and `npm run build` (in client/) before reporting done.
- Commit when the task is done. Do not push.
- End your report with: files changed, how to run, test result, what is left.

@AGENTS.md

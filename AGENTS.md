# AGENTS.md

Codemini CLI is a local-first coding agent. Preserve Windows and PowerShell compatibility alongside Linux and macOS. Use the project index to find entry points, then verify against source before editing.

- CLI dispatch starts in `src/cli.js`. Chat, execution modes, and delegation start in `src/core/chat-runtime.js`. Prompt ownership is mapped in `docs/agents/system-prompts.md`.
- Web API changes start in `codemini-web/server.js`. Chat UI state starts in `codemini-web/client/src/context/app-context.jsx`. Regenerate `codemini-web/dist` via `npm run build:web`.
- Run `npm test` for runtime changes. For focused runs use `node scripts/run-tests.js <test files>` to isolate user configuration. Build the Web UI when changing it.
- The opt-in SQLite memory engine (`memory.engine: 'sqlite'`) lives in `src/core/memory/`; see `docs/agents/memory-sqlite.md`.
- Read `CONTEXT.md` and relevant decisions in `docs/adr/` when changing domain behavior. Issue tracker and triage conventions are in `docs/agents/issue-tracker.md` and `docs/agents/triage-labels.md`.

# Feishu mode

Codemini does not connect to Feishu (Lark) itself. Your own bot process receives messages with its own SDK, runs `codemini feishu run <key> <task>` for each one, and sends the stdout back to the chat. Each private chat and each group gets its own persistent Codemini session. The user guide, with a spawn example, is the root `feishu.md`.

## Commands

```
codemini feishu run <key> <task...> [--project <dir>] [--approval review|auto]
codemini feishu sessions          # key -> current session bindings (JSON)
codemini feishu sessions --all    # every Feishu session, rotated ones included
codemini feishu reset <key>       # forget the binding; next task starts a new session
```

- `run` opens no connection and sends nothing. Chat output goes to stdout, diagnostics to stderr; exit code 0 = finished, 1 = run or CLI error, 130 = stopped by SIGINT/SIGTERM.
- Escalated commands are denied, because nobody can answer an approval from a one-shot run.
- `serve` and `run --post` were removed together with the built-in SDK; both now fail with exit code 1 and point here.

## Sessions

- Key: `p2p:<open_id>` for private chats, `group:<chat_id>` for groups, optionally `group:<chat_id>:thread:<id>`. The caller builds the key.
- The mapping lives in the global SQLite database (`feishu_bindings`; additive tables, schema version unchanged).
- Every session a key has used is recorded in `feishu_sessions`. These sessions are left out of the Web/desktop sidebar, the TUI session history and the preferred-session lookup when a project opens; `listSessions(..., { includeFeishu: true })` opts back in. Background memory review skips them. `codemini feishu sessions --all` lists them. On each database open, `feishu_bindings` is backfilled into `feishu_sessions`; sessions rotated away before the upgrade are not recoverable and stay listed.
- The caller must run one task per key at a time; `run` has no cross-process lock.
- After `feishu.idle_reset_hours` (default 24) without activity, the next task starts a new session. The old session's latest compaction summary (or, if it never compacted, its last few turns) is prepended to that first task inside `<previous-session-summary>`. Nothing is added to the system prompt, so the prompt cache prefix is unchanged.

Task texts handled without calling the model:

| Task text | Effect |
|---|---|
| `/new`, `/reset` | Bind a fresh session (no carry-over). |
| `/stop` | Stop the run in this process; a one-shot run has none, so stop another `run` with SIGTERM. |
| `/status` | Key, session id, project, mode, approval mode. |
| `/help` | List these. |

Any other `/name` goes to Codemini as usual (commands and skills). Texts starting with `!` are refused.

## Approvals

The default is `approval_mode: auto`: rule allows and the auto allowlist run directly, everything else goes to the LLM reviewer, and low/medium-risk commands it recommends run without asking. Anything it escalates is denied, and stdout gets a line `需要人工审批，一次性运行无法审批，已拒绝：<command>`. `review` therefore denies every shell command and edit. `full_access` is refused unless `feishu.allow_full_access: true`.

## Settings (`feishu.*`)

| Key | Default | |
|---|---|---|
| `project_dir` | cwd | Project for new sessions; `--project` overrides. |
| `mode` | `code` | Execution mode for Feishu sessions only. |
| `approval_mode` | `auto` | `review`, `auto`; `full_access` needs `allow_full_access`. |
| `allow_full_access` | `false` | |
| `idle_reset_hours` | `24` | |
| `max_concurrency` | `2` | Runs across different keys inside one process. |
| `max_message_chars` | `4000` | Long replies are split on line breaks; code fences are closed and reopened. |
| `progress` | `true` | Print assistant text written alongside tool calls as it happens. |

Retired keys (`transport`, `transport_options`, `app_id`, `app_secret`, `domain`, `ws_url`, `insecure_tls`, `allow_users`, `allow_chats`, `approvers`, `require_mention`, `thread_sessions`, `approval_timeout_s`) are ignored. `run` names any it finds in one stderr line and never edits the config.

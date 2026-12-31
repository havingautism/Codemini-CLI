# Feishu mode

Codemini does not connect to Feishu (Lark) itself. Your own bot process receives messages with its own SDK, runs `codemini feishu run <key> <task>` for each one, and sends the stdout back to the chat. Each private chat and each group gets its own persistent Codemini session. The user guide, with a spawn example, is the root `feishu.md`.

## Commands

```
codemini feishu run <key> [--project <dir>] [--approval review|auto|full-access] [--output text|ndjson] [--image <path>]... [--file <path>]... [--stdin | --cancel-on-stdin] -- <task...>
codemini feishu sessions          # key -> current session bindings (JSON)
codemini feishu sessions --all    # every Feishu session, rotated ones included
codemini feishu reset <key>       # forget the binding; next task starts a new session
```

- `run` opens no connection. Chat output goes to stdout and diagnostics go to stderr. Exit code 0 means finished, 1 means a run or CLI error, and 130 means cancelled. With `--output ndjson`, each reply chunk is one JSON object with `type: "reply"` and `text`. Send `stop\n` to stdin when `--cancel-on-stdin` is set.
- `--image` / `--file` (repeatable, up to 8, 20 MB each, paths relative to cwd) go through `src/core/attachments.js`, the same code as a Web paste/upload: images become `model_images` (WebP, max 1568 px), documents and UTF-8 text are inlined in the `<uploaded_attachments>` block (80k chars max), other binaries are rejected. Files are copied into `<config>/web-ui-uploads/<session>/`, so callers can delete temp files. A bad path, type or size exits 1 before any model call. With `model.vision: false` (text-only model) images are passed as paths only and stderr says so; unset means images are sent, as on Web. `codemini run` takes the same flags (files are read in place there).
- Escalated commands are denied, because nobody can answer an approval from a one-shot run.
- `serve` and `run --post` were removed together with the built-in SDK; both now fail with exit code 1 and point here.

## Sessions

- Key: `p2p:<open_id>` for private chats, `group:<chat_id>` for groups, optionally `group:<chat_id>:thread:<id>`. The caller builds the key.
- The mapping lives in the global SQLite database (`feishu_bindings`; additive tables, schema version unchanged).
- Every session a key has used is recorded in `feishu_sessions`. These sessions are hidden from the Web/desktop sidebar, the TUI history and the preferred-session lookup. Use `codemini feishu sessions --all` to list them. Each database open backfills `feishu_sessions` from existing bindings. Sessions rotated away before the upgrade may still appear in history.
- Feishu uses the same user and project memory scopes, tool permissions and review settings as ordinary sessions in the selected mode. The review backlog includes hidden sessions via `listSessions(..., { includeFeishu: true })` so a later process can review them after a one-shot run exits.
- The caller must run one task per key at a time; `run` has no cross-process lock.
- After `feishu.idle_reset_hours` (default 24) without activity, the next task silently starts a new session. The first model request includes the latest compaction summary or the last few turns inside `<previous-session-summary>`. The original user message stays separate for history, recall and memory permissions.

Task texts handled without calling the model:

| Task text | Effect |
|---|---|
| `/new`, `/reset` | Bind a fresh session (no carry-over). |
| `/stop` | Stop the run in this process; a one-shot run has none, so stop another `run` with SIGTERM. |
| `/status` | Key, session id, project, mode, approval mode. |
| `/help` | List these. |

Any other `/name` goes to Codemini as usual (commands and skills). Texts starting with `!` are refused.

## Approvals

The default is `approval_mode: auto`. Rules apply in every mode. Auto evaluates eligible asks and denies requests that still need a human decision. Review denies asks in a one-shot process. Full access skips asks while enforcing deny rules and sandbox limits, and requires `feishu.allow_full_access: true`.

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

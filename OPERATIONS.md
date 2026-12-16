# Operations Guide

## Session history retention

Conversation history is retained until manually deleted. Completing a turn never
deletes other sessions based on age or count. Legacy `sessions.auto_prune`,
`sessions.max_sessions`, and `sessions.retention_days` settings have no effect.

The sidebar initially loads five conversations per active project and ten general
conversations. “Load more” requests the next page for that group; older history has
no 200-session cutoff. The Sessions view can also load further pages. Refreshes
preserve already expanded history. Session message content loads when a conversation
is opened, separately from these paginated summaries.

## Purpose

`npm test` runs in a fresh isolated global configuration directory. To run focused
tests with the same protection, use `npm test -- tests/config-store-safety.test.js`.
The test runner does not inherit the real user's `CODEMINI_GLOBAL_DIR`.

This document is the day-to-day operator guide for Codemini CLI.

Use it for:
- common commands
- interactive chat workflow
- execution modes and approvals
- session recovery
- troubleshooting combos

Use [deployment.md](./deployment.md) for packaging, installation, and deployment instead.

## Core Commands

```text
codemini [prompt] [--plain] [--model <name>] [--fast]
codemini chat [prompt] [--session <id>] [--plain] [--model <name>] [--fast]
codemini run <task> [--model <name>] [--fast]
codemini run --harness <role> <task> [--model <name>] [--fast]
codemini run --pipeline <task> [--model <name>] [--fast]
codemini web [--port <port>] [--project <path>] [--session <id>] [--model <name>] [--no-open] [--host <addr>]
codemini config set|get|list|reset <key> [value]
codemini doctor
codemini skill list|install|update|enable|disable|inspect|reindex
```

## First-Time Setup

### Windows / PowerShell

```powershell
codemini config set gateway.base_url https://your-internal-gateway/v1
codemini config set gateway.api_key your_token
codemini config set model.name your_model_id
codemini config set shell.default powershell
codemini config set ui.language en
codemini doctor
```

### macOS / Linux

```bash
codemini config set gateway.base_url https://your-internal-gateway/v1
codemini config set gateway.api_key your_token
codemini config set model.name your_model_id
codemini config set shell.default bash
codemini config set ui.language en
codemini doctor
```

## Common Command Combos

### Start an interactive session

```powershell
codemini
```

Good first prompts:

```text
Read the README and summarize what this repository does.
Search for auth-related code and show me the key entrypoints.
Locate where shell.default is applied and explain the flow.
```

### Run a one-off task

```powershell
codemini run "Search the repo for configuration loading logic, inspect the relevant files, and summarize how config is merged."
```

### Inspect current configuration

```powershell
codemini config get shell.default
codemini config get model.name
codemini config get ui.language
codemini config list
```

### Change runtime settings quickly

```powershell
codemini config set shell.default powershell
codemini config set ui.language en
codemini config set soul.coding professional
codemini config set soul.daily playful
```

```bash
codemini config set shell.default bash
codemini config set ui.language zh
```

Soul config uses `soul.coding` (coding mode) and `soul.daily` (daily mode). The old `soul.preset` key is migrated automatically if still present.

### Limit model output

Set the per-request output limit for chat, `codemini run`, and research generation. Use a positive integer within the configured model's supported range.

```text
codemini config set model.max_output_tokens 8192
codemini config set model.max_output_tokens null
```

You can set or clear **Max Output Tokens** under **Model** in Web Settings. When the setting is cleared, OpenAI-compatible gateways choose their own limit. The Anthropic adapter uses its existing 16,384-token default. Internal calls with a dedicated budget, such as title generation and command review, retain that budget.

### Execution modes

Two modes are available (`execution.mode`): `normal` and `plan`.

```bash
codemini config set execution.mode normal   # daily chat and lighter tasks
codemini config set execution.mode plan     # code-focused work with direct editing and optional subagents
```

Approval modes (`execution.approval_mode`): `review`, `auto`, `full_access`.

```bash
codemini config set execution.approval_mode review
codemini config set execution.approval_mode auto
codemini config set execution.approval_mode full_access
```

### Sandbox (Windows / Linux / macOS)

Commands run on the host under OS confinement. macOS uses Seatbelt. Linux requires `bwrap` and `socat` for the default deny-network policy. With network access enabled, Linux can use the npm Landlock launcher (`node-addon-landlock-run`) for filesystem confinement. Windows uses the `srt-win.exe` shipped inside `@anthropic-ai/sandbox-runtime` with a system-wide installation of PowerShell 7 or the built-in Windows PowerShell. No image pull is required.

Windows needs one elevated setup per machine. In the local Web UI, choose **Enable Windows sandbox** in Terminal settings or in the composer's sandbox menu and approve the Windows prompt. The Web UI setup provisions the sandbox account and network rules. For CLI setup, run:

```powershell
npx @anthropic-ai/sandbox-runtime windows-install
```

```bash
codemini config set sandbox.mode workspace-write   # default on every platform
codemini config set sandbox.mode read-only
codemini config set sandbox.mode danger-full-access
codemini config set sandbox.enabled false          # explicit host execution
codemini config set sandbox.backend auto           # OS confinement when the platform sandbox is ready
codemini config set sandbox.network none           # default; 'allow-all' permits egress
```

| Mode | Effect |
| --- | --- |
| `workspace-write` | OS confinement with a writable workspace and the active session's tool-artifact directory when present. Current-session uploads are read-only; shared app directories are not writable grants. |
| `read-only` | OS confine with a read-only workspace |
| `danger-full-access` | Explicit host execution without confinement |

| Network | Effect |
| --- | --- |
| `none` (default) | Sandboxed commands have no egress |
| `allow-all` | Sandboxed commands may use the network (npm/pip/git/curl keep working) |

If an enabled sandbox cannot start, Codemini refuses to run that command unconfined. On Windows, automatic `workspace-write` in Review or Auto approval can select host PowerShell when the startup probe finds the sandbox unavailable. Explicit `sandbox.enabled true` and read-only mode require confinement. Run `codemini doctor` to check the OS sandbox. PowerShell's `Invoke-WebRequest` and `System32\curl.exe` cannot complete HTTPS inside the Windows restricted token; Node, Python, and Git for Windows can.

The OS sandbox enforces the filesystem boundary. Approval mode controls command review. Windows keeps `apply_patch`, and sandboxed commands use PowerShell. The approval selector also applies to a read-only sandbox.

With a sandbox, Review asks for confirmation before each shell command. Auto runs recognized safe commands directly and uses model review for other commands. A confident allow verdict can run within policy. Hard gates and sandbox escalations require confirmation. Full Access skips reviews and runs within the current sandbox limits.

On Windows, PowerShell can show `CodeminiWorkspace:\\` as its current location when it cannot resolve the host profile's parent directories. This PowerShell drive points at the opened workspace for that command. `(Get-Location).ProviderPath` shows the underlying Windows path.

### Run diagnostics

```powershell
codemini doctor
codemini config list
codemini --plain
```

Use this when you want to separate:
- gateway issues
- config issues
- TUI-only issues

## TUI Slash Commands

The terminal TUI recognizes these slash commands (type `/` for the autocomplete list):

```text
/compact   compress the current conversation context
/dream     consolidate memory inbox evidence into durable memory
/reflect   turn the current workflow into a reviewable skill
/inbox     show the memory inbox
/coding    switch to coding mode
/daily     switch to daily mode
/tools     expand or collapse process details
/history   open session history
/help      show keyboard shortcuts
```

In the input line:

- `/` opens the command autocomplete list.
- `@` references a workspace file.
- `!` runs a shell command.

Note:
- The old manual `/tasks` board has been removed.
- For complex single-task work, the assistant maintains an internal session todo checklist automatically and shows it in the TUI.
- Plan/spec flows are driven by execution mode and tool calls, not by TUI slash commands; see [Plan and spec flow](#plan-and-spec-flow).

Available harness roles for `codemini run --harness <role>`:

```text
explorer
architect
advisor
coder
refactorer
reviewer
tester
debugger
writer
summarizer
```

## Useful Workflows

### Repo exploration

```text
Search the README for skill-related documentation.
Continue into the relevant files and explain how skill loading works.
Find where shell.default is used and summarize the config path.
```

### Plan and spec flow

Codemini has two execution modes (`execution.mode`): `normal` (Daily) and `plan` (Coding). In plan mode the agent drafts a plan or spec, surfaces it for review, and proceeds after approval.

In the Web UI, pending plan and spec reviews appear as dialogs (Plan review / Spec approval) with confirm, edit, and discard actions. In the TUI, switch mode with `/coding` or `/daily`, and approve or reject tool-level approvals with the approval dialog.

Write specs as markdown under `.codemini/workspace/specs/` and implement directly. `create_plan` has been retired — use `run_subagent` for isolated chunks or implement directly.

### Session recovery

```text
/history
```

opens the session history picker; select a session to resume it.

You can also load a specific session directly:

```powershell
codemini chat --session <session_id>
codemini web --session <session_id>
```

### Skill management

```powershell
codemini skill list
codemini skill inspect my-skill
codemini skill install .\my-skill
codemini skill install --no-hooks .\my-skill
codemini skill update my-skill
codemini skill enable my-skill
codemini skill disable my-skill
codemini skill reindex
```

- `install` supports `--no-hooks` (skip bundled hooks); it installs into the global skills directory.
- `list` and `inspect` accept `--scope=all|global|builtin`.
- `update <name>` refreshes a skill installed from a git/package source.

## Better Prompt Patterns

These usually work better:

- `Search for auth-related code, inspect the most relevant files, then summarize the login flow.`
- `Locate where shell.default takes effect and point me to the key files.`
- `Update the README so English is first, but keep a Chinese section below.`
- `Investigate why run_command keeps failing. Check config first, then the execution chain.`

These are usually weaker:

- `Look at this project.`
- `Optimize this.`

Better prompts usually specify:
- what to search
- what to inspect
- what output format you want back

## TUI Keys

From the `/help` dialog:

| Key | Action |
| --- | --- |
| `Enter` | Send |
| `Ctrl+Enter` | Send / jump queue |
| `Shift+Enter` / `Ctrl+J` | New line |
| `↑` / `↓` | Input history |
| `Wheel` / `Shift+↑` / `Shift+↓` | Scroll conversation |
| `PageUp` / `PageDown` | Scroll one page |
| `Ctrl+Shift+↑` / `Ctrl+Shift+↓` | Jump prompts |
| `/` | Commands autocomplete |
| `Ctrl+O` / `/tools` | Process details |
| `Ctrl+T` | Body only / full view |
| `Esc` | Stop / home |
| `Ctrl+C` | Clear / exit |

## Release Management

### Release Checklist

For information on how to perform a release, please see the [Release Checklist](RELEASE_CHECKLIST.md) document. Desktop installers are described in [DESKTOP.md](./DESKTOP.md).

### Goal rounds and progress handoffs

Acceptance checks retain up to 64 tool receipts. The latest 12 keep detailed output and the older 52 use shorter excerpts, prioritizing successful receipts cited for earlier criteria. Each check reassesses those receipts against later changes. Failed operations, including partially applied patches, cannot establish completion.

A Goal can finish in one round if its acceptance criteria already have evidence. For larger work, each round targets the next verifiable milestone instead of attempting the entire plan. The existing Goal round limit still applies. There is no Goal-specific fixed step limit: the usual execution step limit and automatic context compaction still apply. The separate acceptance check decides whether there is more work, and another round can start without the user sending a message.

The agent submits a short Markdown handoff at a milestone boundary. Codemini saves the latest structured checkpoint and tool receipt references in the Goal state, injects the handoff into the next round, and shows it on the Goal card; it also attempts to save a local Markdown snapshot under `goal-progress/<goal-id>/round-<n>.md` in the Codemini config directory, outside the repository. If the agent does not submit a handoff, the runtime records that fact and references available tool receipts. Handoffs are not acceptance evidence. Resume retries an interrupted acceptance check without replaying the completed round.

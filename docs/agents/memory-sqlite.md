# SQLite memory engine

The default engine is `sqlite`. The earlier engine also uses SQLite, with its user and global
memories in `codemini.sqlite` and project memories in `index.sqlite`. The new engine uses a
separate `memory.sqlite` with versioned facts and automatic migration on first use per project.
Set `memory.engine: 'legacy'` to keep using the earlier engine. Code: `src/core/memory/`.
Tests: `tests/memory-sqlite-engine.test.js`, `tests/memory-sqlite-runtime.test.js`, and the
sqlite case in `tests/memory-cache-prefix.test.js`.

## Switches

- `memory.enabled` (default `true`) is the master switch for **both** engines.
  Set it in the Web/Desktop Context settings, or with `codemini config set memory.enabled false`.
  When it is `false`: no L0 / bootstrap text in the prompt, no per-turn recall, no memory
  tools (`memory_search`, `memory_read`, `session_search`, `save_memory`, `forget_memory`,
  and the legacy `list_memory` / `search_memory` / `dream_consolidate`), no worker or
  Dream jobs, no auto-migrate, and no memory guidance in the system prompt. Existing
  data is left untouched and becomes available again when the switch is turned back on.
  An explicit `codemini memory migrate` still runs (it is not auto-migrate).
- `memory.bootstrap.enabled` (and the older alias `memory.inject_on_session_start`)
  only controls the **legacy** engine's session bootstrap block. It does not hide the
  sqlite engine's L0 `<core_memory>`: sqlite manages its own core snapshot.
- Engine-specific sqlite flags stay under `memory.sqlite.*` (`path`, `llm_reflection`,
  `llm_reconcile`, `auto_migrate`).

## Invariants

- One SQLite file (`<config>/memory/memory.sqlite`, override `memory.sqlite.path`) is the
  authoritative store: facts, bitemporal versions, ACL, purpose grants, tombstones, lineage,
  change events, job queue, idempotency keys, migration map and effective Skill versions.
- Lexical retrieval only: FTS5 + BM25. No vectors, no embeddings, no extension loading.
- FTS5 (`mem_fts`), the Markdown view and the L0 snapshot are derived. Only the worker
  writes FTS rows; they are eventually consistent.
- `access.js` is the only read path. Each call runs in its own short read transaction
  (`freshRead`), refuses to run inside an open transaction, and joins every BM25 hit back to
  the current version, tombstones, ACL and purpose grants. Deletes, revokes and purpose
  changes apply to the next read even while FTS rows are stale.
- Authorization is a SQL predicate inside the ranked query (`... JOIN auth ... ORDER BY bm25
  LIMIT k`), never a post-filter. Deny wins: the scope must grant the purpose and no per-item
  deny may exist.
- Permission and deletion are always judged on the latest state, including as-of reads.
- Explicit user writes (`writer.js`) are synchronous: one `BEGIN IMMEDIATE` transaction,
  idempotency key, optimistic lock on `mem_facts.revision`.
- The worker reads `mem_events` through a cursor, enqueues deduplicated jobs, and runs each
  job as async `prepare` (LLM call) + sync `commit` that re-checks version, tombstones and
  grants. Retry with backoff, dead letter, lease recovery. Dreaming stages never emit
  `add`/`update`, so they cannot re-trigger themselves.
- Deleted content hashes are kept per scope; extraction and migration never write them back.
  Deleting a source invalidates facts derived from it (`mem_lineage`).

## Scopes

Active: `user` (personal, id `local`) and `project` (id = `getProjectMemoryKey(workspaceRoot)`).
`agent` and `team` stay in the schema CHECKs but `writer.js` rejects them.
Reads default to `[project, user]`; when a project and a user entry share a semantic key or
content, the project entry wins (`preferProjectScope`). Admission (`admission.js`
`classifyScope`) sends repo/file/architecture content to project, everything else to user;
mixed or contradicting signals land in project as `candidate` with `scope_pending = 1`, which
Reflection never activates. `writer.resolveScope` settles it.
First use of a scope makes `user:local` owner and grants all four purposes once
(`mem_meta bootstrap:*`), so a later revoke is never undone by a restart.

## Runtime wiring (`memory/runtime.js`)

- L0: `chat-runtime.js` freezes `<core_memory>` per session (`memoryBootstrapSnapshot` +
  `memoryCoreFrozen`) whenever `memory.enabled` is on; `memory.bootstrap.enabled` is ignored
  here. Every turn `planSnapshotRefresh` re-reads the latest state: edits go to
  `<memory_corrections>` in the turn's user prompt; a deleted or revoked frozen fact forces a
  rebuild of the system prompt on that turn. `codemini run` and harness prompts get the
  block through `buildMemorySnapshot`.
- Tools (`memory/tools.js`): `memory_search`, `memory_read`, `session_search` are direct tools;
  `save_memory` / `forget_memory` keep their names (deferred) and hit `writer.js`;
  `list_memory`, `search_memory`, `dream_consolidate` are removed. Definitions are static.
- Session review (`memory-session-review.js`): user/tool messages are stored as L2 raw records
  in the project scope, one `extract` job is queued with both scopes offered, and the worker
  drains in the background. Prompts: `memory/prompts.js`. Optional LLM reflection:
  `memory.sqlite.llm_reflection`. Feishu sessions are still skipped. Legacy inbox capture
  (compact summaries, prompt capture, plan lessons, and tool-failure tracking) is off under this engine.
  Tool-failure recovery reads from the legacy store only when that engine is selected.
- Web, desktop, TUI, `codemini run` and `codemini feishu run` all go through these paths.

## Migration (`memory/migrate-legacy.js`)

`codemini memory migrate [--dry-run] [--project <dir>] [--backup-dir <dir>]`, and automatically
on first use per project unless `memory.sqlite.auto_migrate` is false. Reads legacy
`memories` rows (user/global from `codemini.sqlite`, project from `index.sqlite`); user and
global both become `user`. Kinds map preference→preference, convention→decision,
lesson→experience, note→domain; pinned → pinned L0, longterm preference → L0, rest L1.
Archived, empty and sensitive rows are skipped. `mem_migrations` makes reruns no-ops; content
tombstoned in the new engine is not re-imported; duplicates are linked. Before the first
write the target file is copied with `VACUUM INTO` and the legacy rows are dumped as JSON
in `<memory dir>/backups/`. Legacy rows are only read (the legacy JSON-to-SQLite import
runs first, as legacy startup does). The Dream inbox
(`memory_queue_entries`) is not migrated.

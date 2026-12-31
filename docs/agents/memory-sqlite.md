# SQLite memory engine

Codemini uses one memory engine backed by `memory.sqlite`. Older versions stored user and global
memories in `codemini.sqlite` and project memories in `index.sqlite`. The new engine uses a
separate `memory.sqlite` with versioned facts and automatic migration on first use per project.
Codemini ignores the retired `memory.engine` field when loading settings and drops it on the next save.
Code: `src/core/memory/`.
Tests: `tests/memory-sqlite-engine.test.js`, `tests/memory-sqlite-runtime.test.js`, and the
sqlite case in `tests/memory-cache-prefix.test.js`.

## Switches

- `memory.enabled` (default `true`) is the master switch.
  Set it in the Web/Desktop Context settings, or with `codemini config set memory.enabled false`.
  When it is `false`: no L0 / bootstrap text in the prompt, no per-turn recall, no memory
  tools (`memory_search`, `memory_read`, `session_search`, `save_memory`, `forget_memory`), no worker or
  Dream jobs, no auto-migrate, and no memory guidance in the system prompt. Existing
  data is left untouched and becomes available again when the switch is turned back on.
  An explicit `codemini memory migrate` still runs (it is not auto-migrate).
- `memory.enabled` controls L0 `<core_memory>` injection. The core snapshot uses
  `memory.bootstrap.max_tokens` for its size budget.
- Engine-specific sqlite flags stay under `memory.sqlite.*` (`path`, `llm_reflection`,
  `llm_reconcile`, `llm_index_aliases`, `auto_migrate`).

## Background search aliases

With memory, retrieval, query expansion and background review enabled, the worker
uses the background model (normally Lite) to generate search terms. Set
`memory.sqlite.llm_index_aliases` to `false` to disable generation and lookup.
Disabling background review alone stops new requests and keeps existing hints searchable.
The model provider may charge for this work. Each drain sends at most ten eligible
L1 facts per scope, processing the local user and current project separately.
This also covers existing facts as the queue drains. Each fact must be active,
undisputed, no longer than 600 characters and authorized for both retrieval and
consolidation. Input consists of short references and screened fact text.
Raw session evidence, internal IDs and project paths from metadata are excluded.

Search uses local FTS5 at read time. The worker checks version and grants again
before indexing. The derived `mem_alias_fts` rows use version IDs and never appear
in summaries or the frozen system prefix. Queries match the original wording
against aliases to avoid chaining synonyms. Simple turns inject at most two facts.
Multi-part requests retain the configured `turn_top_k` budget. Explicit search
keeps its own result limit. A failed batch leaves ordinary lexical search available
and defers another attempt in the same scope for five minutes.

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
  `save_memory` / `forget_memory` are direct tools and hit `writer.js` (subject to the mode's tool permissions);
  `list_memory`, `search_memory`, `dream_consolidate` are removed. Definitions are static.
  Chat checks memory mutations at execution time using the current user message.
  A durable preference or save request can authorize a write. Deletion requires an
  explicit request to forget. Expanded files and prior session summaries cannot
  authorize either operation. Feishu follows the same rules and background
  review settings as other sessions, including when hidden from session lists.
- Session review (`memory-session-review.js`): user/tool messages are stored as L2 raw records
  in the project scope, one `extract` job is queued with both scopes offered, and the worker
  drains in the background. Prompts: `memory/prompts.js`. Optional LLM reflection:
  `memory.sqlite.llm_reflection`. Feishu sessions are still skipped. The legacy Dream inbox is gone: nothing writes
  to `memory_queue_entries` any more (the table itself is left in existing databases).
  The explicit Capture action and fork-join proposals write to the SQLite memory DB
  (Capture as an active fact, fork proposals as `candidate` facts for reflection).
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
runs first, as legacy startup does). The legacy Dream inbox
(`memory_queue_entries`) is not migrated and is no longer written.

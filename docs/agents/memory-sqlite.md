# SQLite memory engine (prototype)

Status: prototype behind `memory.engine: 'sqlite'` (default `legacy`). Nothing in the
runtime calls it yet. Code: `src/core/memory/`. Tests: `tests/memory-sqlite-engine.test.js`.

## Invariants

- One SQLite file (`<config>/memory/memory.sqlite`) is the authoritative store: facts,
  bitemporal versions, ACL, purpose grants, tombstones, lineage, change events, job queue,
  idempotency keys and effective Skill versions.
- FTS5 (`mem_fts`), vectors (`mem_vectors`), the Markdown view and the L0 snapshot are
  derived. Only the worker writes FTS/vector rows; they are eventually consistent.
- `access.js` is the only read path. Each call runs in its own short read transaction
  (`freshRead`), refuses to run inside an open transaction, and joins every ranked list
  back to the current version, tombstones, ACL and purpose grants. So deletes, revokes
  and purpose changes apply to the next read even while derived rows are stale.
- Authorization is a SQL predicate inside each ranked query (`... JOIN auth ... ORDER BY
  bm25 / distance LIMIT k`), never a post-filter.
- Permission and deletion are always judged on the latest state, including as-of reads.
- Explicit user writes (`writer.js`) are synchronous: one `BEGIN IMMEDIATE` transaction,
  idempotency key, optimistic lock on `mem_facts.revision`.
- The worker (`worker.js`) reads `mem_events` through a cursor, enqueues deduplicated
  jobs, and runs each job as async `prepare` (LLM/embedding) + sync `commit` that
  re-checks version, tombstones and grants. Retry with backoff, dead letter, lease
  recovery. Dreaming stages never emit `add`/`update`, so they can't re-trigger themselves.
- Deleted content hashes are kept per scope; extraction never writes them back.
  Deleting a source invalidates facts derived from it (`mem_lineage`, relation `derived`).

## Search

BM25 over `mem_fts` (unicode61 over Intl.Segmenter words + CJK bigrams) and cosine
distance over `mem_vectors`, fused with RRF (k=60). Vector distance runs as
`vec_distance_cosine` when the optional `sqlite-vec` extension loads, else as a JS UDF
with the same contract. Both run inside the authorized SQL, so filtering happens before
Top-K. The default embedder is a deterministic local stub; an OpenAI-compatible
`/embeddings` client is available but not wired.

## Not done yet

LLM extraction/reflection prompts, runtime/tool wiring (`memory_search`, `memory_read`,
`session_search`), migration from the legacy `memories` table, UI, Team scope roles
beyond owner/editor/reader, and an ANN index (`vec0`) for large stores.

// Authoritative memory schema (design blocks 2, 3, 5, 6, 7, 8, 9).
// Everything here lives in one SQLite file. FTS rows are a derived view
// rebuilt by the worker; reads never trust them without joining back.
// Scope types agent/team exist in the schema but are disabled (see writer.js).

export const MEMORY_SCHEMA_VERSION = 4;

export const MEMORY_DDL = `
  -- Transaction time: one row per write transaction (monotonic).
  CREATE TABLE IF NOT EXISTS mem_tx (
    tx INTEGER PRIMARY KEY AUTOINCREMENT,
    at_ms INTEGER NOT NULL,
    origin TEXT NOT NULL
  ) STRICT;

  -- Scope-level access control (RBAC + scope). role: owner | editor | reader.
  CREATE TABLE IF NOT EXISTS mem_acl (
    acl_id INTEGER PRIMARY KEY,
    principal TEXT NOT NULL,
    scope_type TEXT NOT NULL CHECK(scope_type IN ('user','agent','project','team')),
    scope_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('owner','editor','reader')),
    granted_tx INTEGER NOT NULL,
    revoked_tx INTEGER
  ) STRICT;
  CREATE INDEX IF NOT EXISTS mem_acl_lookup ON mem_acl(principal, scope_type, scope_id) WHERE revoked_tx IS NULL;

  -- One logical memory. status: active | candidate | deleted | invalidated.
  CREATE TABLE IF NOT EXISTS mem_facts (
    fact_id TEXT PRIMARY KEY,
    scope_type TEXT NOT NULL,
    scope_id TEXT NOT NULL,
    category TEXT NOT NULL CHECK(category IN ('preference','decision','domain','experience','candidate','raw')),
    layer TEXT NOT NULL CHECK(layer IN ('L0','L1','L2')),
    status TEXT NOT NULL CHECK(status IN ('active','candidate','deleted','invalidated')),
    semantic_key TEXT NOT NULL DEFAULT '',
    revision INTEGER NOT NULL DEFAULT 1,
    current_version INTEGER NOT NULL DEFAULT 1,
    created_by TEXT NOT NULL,
    origin TEXT NOT NULL CHECK(origin IN ('user','worker','import')),
    pinned INTEGER NOT NULL DEFAULT 0,
    -- 1 = admission could not tell user vs project; waits for a human decision.
    scope_pending INTEGER NOT NULL DEFAULT 0,
    -- Times the fact was actually used (memory_read, cited in a reply); drives decay.
    hit_count INTEGER NOT NULL DEFAULT 0,
    last_used_ms INTEGER,
    confirm_count INTEGER NOT NULL DEFAULT 0,
    -- 1 = repo files read in a session contradict it (or reconciliation flagged a conflict):
    -- kept for review, never injected into L0, flagged in search results.
    disputed INTEGER NOT NULL DEFAULT 0,
    dispute_note TEXT NOT NULL DEFAULT '',
    created_tx INTEGER NOT NULL,
    updated_tx INTEGER NOT NULL,
    deleted_tx INTEGER
  ) STRICT;
  CREATE INDEX IF NOT EXISTS mem_facts_scope ON mem_facts(scope_type, scope_id, status, layer);
  CREATE INDEX IF NOT EXISTS mem_facts_key ON mem_facts(scope_type, scope_id, semantic_key);

  -- Bitemporal versions. Valid time = when it is true in the world;
  -- transaction time = when the system believed it. NULL upper bound = open.
  CREATE TABLE IF NOT EXISTS mem_versions (
    vid INTEGER PRIMARY KEY,
    fact_id TEXT NOT NULL REFERENCES mem_facts(fact_id),
    version INTEGER NOT NULL,
    content TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    search_text TEXT NOT NULL DEFAULT '',
    epistemic TEXT NOT NULL CHECK(epistemic IN ('fact','inference')),
    confidence REAL NOT NULL DEFAULT 0.8,
    source_kind TEXT NOT NULL DEFAULT '',
    source_ref TEXT NOT NULL DEFAULT '',
    evidence_json TEXT NOT NULL DEFAULT '[]',
    content_hash TEXT NOT NULL,
    valid_from_ms INTEGER NOT NULL,
    valid_to_ms INTEGER,
    tx_from INTEGER NOT NULL,
    tx_to INTEGER,
    supersedes_vid INTEGER
  ) STRICT;
  CREATE INDEX IF NOT EXISTS mem_versions_current ON mem_versions(fact_id) WHERE tx_to IS NULL;
  CREATE INDEX IF NOT EXISTS mem_versions_tx ON mem_versions(fact_id, tx_from, tx_to);

  -- Purpose authorization (cross-session use, injection, retrieval, consolidation).
  -- A grant targets either one fact or a whole scope.
  CREATE TABLE IF NOT EXISTS mem_purpose_grants (
    grant_id INTEGER PRIMARY KEY,
    fact_id TEXT,
    scope_type TEXT,
    scope_id TEXT,
    purpose TEXT NOT NULL CHECK(purpose IN ('retrieval','context_injection','consolidation','cross_session')),
    effect TEXT NOT NULL DEFAULT 'allow' CHECK(effect IN ('allow','deny')),
    granted_tx INTEGER NOT NULL,
    revoked_tx INTEGER,
    CHECK ((fact_id IS NOT NULL) <> (scope_id IS NOT NULL))
  ) STRICT;
  CREATE INDEX IF NOT EXISTS mem_purpose_fact ON mem_purpose_grants(fact_id, purpose) WHERE revoked_tx IS NULL;
  CREATE INDEX IF NOT EXISTS mem_purpose_scope ON mem_purpose_grants(scope_type, scope_id, purpose) WHERE revoked_tx IS NULL;

  -- Tombstones keep content hashes so deleted memory is never regenerated.
  CREATE TABLE IF NOT EXISTS mem_tombstones (
    fact_id TEXT PRIMARY KEY,
    scope_type TEXT NOT NULL,
    scope_id TEXT NOT NULL,
    deleted_tx INTEGER NOT NULL,
    reason TEXT NOT NULL DEFAULT ''
  ) STRICT;
  CREATE TABLE IF NOT EXISTS mem_tombstone_hashes (
    scope_type TEXT NOT NULL,
    scope_id TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    fact_id TEXT NOT NULL,
    PRIMARY KEY (scope_type, scope_id, content_hash)
  ) STRICT;

  -- Provenance: derived fact <- source fact. Deleting a source invalidates derived.
  CREATE TABLE IF NOT EXISTS mem_lineage (
    derived_fact_id TEXT NOT NULL,
    source_fact_id TEXT NOT NULL,
    source_vid INTEGER,
    relation TEXT NOT NULL DEFAULT 'derived',
    PRIMARY KEY (derived_fact_id, source_fact_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS mem_lineage_source ON mem_lineage(source_fact_id);

  -- Change events (add/update/delete/revoke) feeding the worker via a cursor.
  CREATE TABLE IF NOT EXISTS mem_events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    fact_id TEXT,
    vid INTEGER,
    origin TEXT NOT NULL,
    tx INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS mem_cursors (
    name TEXT PRIMARY KEY,
    last_seq INTEGER NOT NULL DEFAULT 0
  ) STRICT;

  -- Durable job queue.
  CREATE TABLE IF NOT EXISTS mem_jobs (
    job_id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL,
    dedupe_key TEXT NOT NULL UNIQUE,
    fact_id TEXT,
    vid INTEGER,
    payload_json TEXT NOT NULL DEFAULT '{}',
    origin TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending','running','done','dead','cancelled')),
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 5,
    next_run_ms INTEGER NOT NULL DEFAULT 0,
    lease_until_ms INTEGER,
    last_error TEXT NOT NULL DEFAULT '',
    created_tx INTEGER NOT NULL,
    finished_tx INTEGER
  ) STRICT;
  CREATE INDEX IF NOT EXISTS mem_jobs_due ON mem_jobs(status, next_run_ms);

  -- Idempotency keys for explicit user writes.
  CREATE TABLE IF NOT EXISTS mem_idempotency (
    key TEXT PRIMARY KEY,
    op TEXT NOT NULL,
    result_json TEXT NOT NULL,
    tx INTEGER NOT NULL
  ) STRICT;

  -- Derived: FTS5 over versions (external content). Maintained only by the worker.
  CREATE VIRTUAL TABLE IF NOT EXISTS mem_fts USING fts5(
    search_text,
    content = 'mem_versions',
    content_rowid = 'vid',
    tokenize = 'unicode61 remove_diacritics 2'
  );

  -- Derived search hints only. rowid is a version, never a mutable fact id.
  CREATE VIRTUAL TABLE IF NOT EXISTS mem_alias_fts USING fts5(
    terms, tokenize = 'unicode61 remove_diacritics 2'
  );

  -- Which versions have FTS rows (so index jobs are idempotent).
  CREATE TABLE IF NOT EXISTS mem_index_state (
    vid INTEGER PRIMARY KEY,
    fts INTEGER NOT NULL DEFAULT 0
  ) STRICT;

  -- Evidence refs already counted for a fact: re-citing the same message is
  -- not a new confirmation (prevents promotion by repeated re-review).
  CREATE TABLE IF NOT EXISTS mem_confirmations (
    fact_id TEXT NOT NULL,
    ref TEXT NOT NULL,
    tx INTEGER NOT NULL,
    PRIMARY KEY (fact_id, ref)
  ) STRICT;

  -- Legacy memory ids already migrated (idempotent migration).
  CREATE TABLE IF NOT EXISTS mem_migrations (
    source TEXT NOT NULL,
    legacy_id TEXT NOT NULL,
    fact_id TEXT NOT NULL,
    tx INTEGER NOT NULL,
    PRIMARY KEY (source, legacy_id)
  ) STRICT;

  -- Procedural memory: Git holds SKILL.md history; SQLite holds what is effective.
  CREATE TABLE IF NOT EXISTS mem_skills (
    name TEXT PRIMARY KEY,
    path TEXT NOT NULL,
    effective_blob TEXT NOT NULL,
    effective_commit TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    description TEXT NOT NULL DEFAULT '',
    synced_tx INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS mem_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
`;

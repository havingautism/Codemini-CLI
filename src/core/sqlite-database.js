import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getBaseConfigDir, getProjectIndexDir } from './paths.js';
import { insertMemoryFtsRow, MEMORY_FTS_DDL } from './memory-fts.js';

const GLOBAL_SCHEMA_VERSION = 23;
const PROJECT_SCHEMA_VERSION = 6;
const databases = new Map();

function configure(db) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    PRAGMA wal_autocheckpoint = 4096;
    PRAGMA journal_size_limit = 67108864;
    PRAGMA cache_size = -32768;
    PRAGMA mmap_size = 268435456;
    PRAGMA temp_store = MEMORY;
  `);
}

function openDatabase(filePath, schema, version) {
  const resolved = path.resolve(filePath);
  const cached = databases.get(resolved);
  if (cached) return cached;
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const db = new DatabaseSync(resolved);
  configure(db);
  db.exec('CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT');
  const current = Number(db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get()?.value || 0);
  if (current > version) {
    db.close();
    throw new Error(`SQLite schema ${current} is newer than supported schema ${version}: ${resolved}`);
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    schema(db, current);
    db.prepare(`
      INSERT INTO schema_meta(key, value) VALUES ('schema_version', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(String(version));
    ensureMemoriesSchema(db);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    db.close();
    throw error;
  }
  databases.set(resolved, db);
  return db;
}

function createGlobalSchema(db, currentVersion = 0) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS scheduled_tasks (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, prompt TEXT NOT NULL,
      project_dir TEXT NOT NULL, mode TEXT NOT NULL, schedule_json TEXT NOT NULL,
      enabled INTEGER NOT NULL, next_run_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS scheduled_tasks_due_idx ON scheduled_tasks(enabled, next_run_at);
    CREATE TABLE IF NOT EXISTS scheduled_task_runs (
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES scheduled_tasks(id) ON DELETE CASCADE,
      scheduled_for TEXT, trigger_kind TEXT NOT NULL, status TEXT NOT NULL,
      session_id TEXT NOT NULL DEFAULT '', owner_id TEXT NOT NULL DEFAULT '',
      snapshot_json TEXT NOT NULL, created_at TEXT NOT NULL, started_at TEXT, finished_at TEXT,
      error TEXT NOT NULL DEFAULT '', UNIQUE(task_id, scheduled_for)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS scheduled_runs_task_idx ON scheduled_task_runs(task_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS scheduled_worker (
      id INTEGER PRIMARY KEY CHECK(id = 1), owner_id TEXT NOT NULL, pid INTEGER NOT NULL,
      lease_until TEXT NOT NULL, heartbeat_at TEXT NOT NULL
    ) STRICT;
  `);
  if (!db.prepare("SELECT name FROM pragma_table_info('scheduled_tasks') WHERE name='approval_mode'").get()) {
    // Existing tasks keep following the configured policy until explicitly edited.
    db.exec("ALTER TABLE scheduled_tasks ADD COLUMN approval_mode TEXT NOT NULL DEFAULT ''");
  }
  if (!db.prepare("SELECT name FROM pragma_table_info('scheduled_tasks') WHERE name='goal_options_json'").get()) {
    db.exec('ALTER TABLE scheduled_tasks ADD COLUMN goal_options_json TEXT');
  }
  db.exec('CREATE INDEX IF NOT EXISTS scheduled_runs_session_idx ON scheduled_task_runs(session_id)');
  db.exec(`
    CREATE TABLE IF NOT EXISTS scheduled_changes (
      id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, session_revision INTEGER NOT NULL
    ) STRICT;
    INSERT OR IGNORE INTO scheduled_changes VALUES (1, 0, 0);
  `);
  // Feishu bridge state. Additive tables only, so the schema version stays put
  // and older Codemini builds can still open this database.
  db.exec(`
    CREATE TABLE IF NOT EXISTS feishu_bindings (
      key TEXT PRIMARY KEY, session_id TEXT NOT NULL, project_dir TEXT NOT NULL,
      chat_id TEXT NOT NULL DEFAULT '', last_active_at TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS feishu_seen (message_id TEXT PRIMARY KEY, seen_at TEXT NOT NULL) STRICT;
    CREATE INDEX IF NOT EXISTS feishu_seen_at_idx ON feishu_seen(seen_at);
    CREATE TABLE IF NOT EXISTS feishu_worker (
      id INTEGER PRIMARY KEY CHECK(id = 1), owner_id TEXT NOT NULL, pid INTEGER NOT NULL,
      lease_until TEXT NOT NULL, heartbeat_at TEXT NOT NULL
    ) STRICT;
    -- Every session a Feishu key ever used. Session lists leave these out.
    CREATE TABLE IF NOT EXISTS feishu_sessions (
      session_id TEXT PRIMARY KEY, key TEXT NOT NULL, created_at TEXT NOT NULL
    ) STRICT;
    -- Backfill from bindings written before this table existed. A binding only
    -- remembers the current session, so sessions rotated away earlier stay listed.
    INSERT OR IGNORE INTO feishu_sessions (session_id, key, created_at)
      SELECT session_id, key, created_at FROM feishu_bindings;
  `);
  for (const operation of ['INSERT', 'UPDATE', 'DELETE']) {
    db.exec(`CREATE TRIGGER IF NOT EXISTS scheduled_tasks_changed_${operation}
      AFTER ${operation} ON scheduled_tasks BEGIN
        UPDATE scheduled_changes SET revision=revision+1 WHERE id=1;
      END;`);
    const hasSession = operation === 'INSERT' ? "NEW.session_id <> ''"
      : operation === 'DELETE' ? "OLD.session_id <> ''" : "NEW.session_id <> '' OR OLD.session_id <> ''";
    db.exec(`CREATE TRIGGER IF NOT EXISTS scheduled_runs_changed_${operation}
      AFTER ${operation} ON scheduled_task_runs BEGIN
        UPDATE scheduled_changes SET revision=revision+1,
          session_revision=session_revision + CASE WHEN ${hasSession} THEN 1 ELSE 0 END WHERE id=1;
      END;`);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS token_usage_records (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      model TEXT NOT NULL DEFAULT '',
      provider TEXT NOT NULL DEFAULT '',
      input_tokens INTEGER NOT NULL,
      output_tokens INTEGER NOT NULL,
      total_tokens INTEGER NOT NULL,
      cached_input_tokens INTEGER NOT NULL,
      cache_write_input_tokens INTEGER NOT NULL,
      reported INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS token_usage_created_idx ON token_usage_records(created_at);
  `);
  const usageColumns = new Set(db.prepare("SELECT name FROM pragma_table_info('token_usage_records')").all().map((row) => row.name));
  for (const [name, type] of Object.entries({
    session_id: "TEXT NOT NULL DEFAULT ''",
    cache_reported: 'INTEGER',
    reasoning_output_tokens: 'INTEGER',
    duration_ms: 'INTEGER',
    waiting_ms: 'INTEGER',
    generating_ms: 'INTEGER',
  })) {
    if (!usageColumns.has(name)) db.exec(`ALTER TABLE token_usage_records ADD COLUMN ${name} ${type}`);
  }
  db.exec('CREATE INDEX IF NOT EXISTS token_usage_session_idx ON token_usage_records(session_id, created_at)');
  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      title TEXT NOT NULL,
      project_dir TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      mode TEXT NOT NULL DEFAULT '',
      state_json TEXT NOT NULL DEFAULT '{}',
      message_count INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE INDEX IF NOT EXISTS sessions_updated_idx ON sessions(updated_at DESC);
    CREATE INDEX IF NOT EXISTS sessions_project_page_idx ON sessions(project_dir, updated_at DESC, id DESC);

    CREATE TABLE IF NOT EXISTS session_messages (
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      ordinal INTEGER NOT NULL,
      role TEXT NOT NULL,
      content_text TEXT NOT NULL DEFAULT '',
      payload_json TEXT NOT NULL,
      PRIMARY KEY(session_id, ordinal)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS session_goal_states (
      session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      payload_json TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS ui_messages (
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      ordinal INTEGER NOT NULL,
      message_id TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT '',
      payload_json TEXT NOT NULL,
      PRIMARY KEY(session_id, ordinal)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS runtime_status (
      session_id TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS harness_episodes (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      project_dir TEXT NOT NULL DEFAULT '',
      started_at TEXT NOT NULL,
      ended_at TEXT,
      mode TEXT NOT NULL DEFAULT 'shadow',
      provider TEXT NOT NULL DEFAULT 'rules',
      status TEXT NOT NULL DEFAULT 'running',
      outcome TEXT NOT NULL DEFAULT '',
      config_hash TEXT NOT NULL DEFAULT '',
      schema_version TEXT NOT NULL DEFAULT 'harness-v1'
    ) STRICT;
    CREATE INDEX IF NOT EXISTS harness_episodes_session_idx
      ON harness_episodes(session_id, started_at DESC);

    CREATE TABLE IF NOT EXISTS harness_events (
      id TEXT PRIMARY KEY,
      episode_id TEXT NOT NULL REFERENCES harness_episodes(id) ON DELETE CASCADE,
      step INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      type TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'runtime',
      parent_id TEXT NOT NULL DEFAULT '',
      payload_json TEXT NOT NULL,
      input_hash TEXT NOT NULL DEFAULT ''
    ) STRICT;
    CREATE INDEX IF NOT EXISTS harness_events_episode_idx
      ON harness_events(episode_id, step, created_at, id);

    CREATE TABLE IF NOT EXISTS harness_tool_reliability (
      tool_name TEXT PRIMARY KEY,
      successes INTEGER NOT NULL DEFAULT 0,
      failures INTEGER NOT NULL DEFAULT 0,
      timeouts INTEGER NOT NULL DEFAULT 0,
      permission_errors INTEGER NOT NULL DEFAULT 0,
      last_error TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS memory_review_jobs (
      session_id TEXT PRIMARY KEY,
      content_hash TEXT NOT NULL DEFAULT '',
      reviewer_version INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      claimed_at TEXT,
      lease_until TEXT,
      reviewed_at TEXT,
      failed_at TEXT,
      next_retry_at TEXT,
      reviewed_message_count INTEGER,
      candidate_count INTEGER,
      last_error TEXT
    ) STRICT;

    CREATE TABLE IF NOT EXISTS memory_queue_entries (
      id TEXT PRIMARY KEY,
      bucket TEXT NOT NULL CHECK(bucket IN ('inbox', 'archive')),
      day TEXT NOT NULL,
      scope TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT '',
      idempotency_key TEXT NOT NULL DEFAULT '',
      payload_json TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS memory_queue_list_idx
      ON memory_queue_entries(bucket, day, created_at, id);
    CREATE INDEX IF NOT EXISTS memory_queue_scope_idx
      ON memory_queue_entries(bucket, scope, day, created_at, id);
    CREATE UNIQUE INDEX IF NOT EXISTS memory_queue_idempotency_idx
      ON memory_queue_entries(idempotency_key) WHERE bucket = 'inbox' AND idempotency_key <> '';

    CREATE TABLE IF NOT EXISTS attachments (
      id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT '',
      path TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      PRIMARY KEY(session_id, id)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS scrapbook_entries (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      source_type TEXT NOT NULL DEFAULT 'manual',
      source_url TEXT NOT NULL DEFAULT '',
      source_session_id TEXT NOT NULL DEFAULT '',
      source_message_id TEXT NOT NULL DEFAULT '',
      source_question_text TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      content_text TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      fetch_status TEXT NOT NULL DEFAULT 'ready',
      sources_json TEXT NOT NULL DEFAULT '[]',
      artifacts_json TEXT NOT NULL DEFAULT '{}'
    ) STRICT;
    CREATE INDEX IF NOT EXISTS scrapbook_entries_updated_idx
      ON scrapbook_entries(updated_at DESC, created_at DESC);

    CREATE TABLE IF NOT EXISTS scrapbook_summary_jobs (
      id TEXT PRIMARY KEY,
      entry_id TEXT NOT NULL REFERENCES scrapbook_entries(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      partial_text TEXT NOT NULL DEFAULT '',
      result_summary TEXT NOT NULL DEFAULT '',
      error_text TEXT NOT NULL DEFAULT ''
    ) STRICT;
    CREATE INDEX IF NOT EXISTS scrapbook_summary_jobs_entry_idx
      ON scrapbook_summary_jobs(entry_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS research_sessions (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      question TEXT NOT NULL DEFAULT '',
      preferences_json TEXT NOT NULL DEFAULT '{}',
      seed_json TEXT NOT NULL DEFAULT '[]',
      budget_json TEXT NOT NULL DEFAULT '{}',
      budget_used_json TEXT NOT NULL DEFAULT '{}',
      phase TEXT NOT NULL DEFAULT 'planning',
      run_state TEXT NOT NULL DEFAULT 'idle',
      last_run_phase TEXT NOT NULL DEFAULT '',
      last_error TEXT NOT NULL DEFAULT '',
      plan_json TEXT NOT NULL DEFAULT '{}',
      timeline_json TEXT NOT NULL DEFAULT '[]',
      conclusions_json TEXT NOT NULL DEFAULT '[]',
      report_markdown TEXT NOT NULL DEFAULT ''
    ) STRICT;
    CREATE INDEX IF NOT EXISTS research_sessions_updated_idx
      ON research_sessions(updated_at DESC, created_at DESC);

    CREATE TABLE IF NOT EXISTS research_questions (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES research_sessions(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      ordinal INTEGER NOT NULL DEFAULT 0,
      text TEXT NOT NULL DEFAULT '',
      success_criteria_json TEXT NOT NULL DEFAULT '[]',
      depends_on_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'pending',
      criteria_met_json TEXT NOT NULL DEFAULT '[]',
      gaps_json TEXT NOT NULL DEFAULT '[]',
      coverage_json TEXT NOT NULL DEFAULT '{}',
      last_scout_at TEXT NOT NULL DEFAULT ''
    ) STRICT;
    CREATE INDEX IF NOT EXISTS research_questions_session_idx
      ON research_questions(session_id, ordinal);

    CREATE TABLE IF NOT EXISTS research_evidence (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES research_sessions(id) ON DELETE CASCADE,
      question_id TEXT NOT NULL REFERENCES research_questions(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      claim TEXT NOT NULL DEFAULT '',
      snippet TEXT NOT NULL DEFAULT '',
      url TEXT NOT NULL DEFAULT '',
      source_label TEXT NOT NULL DEFAULT '',
      confidence TEXT NOT NULL DEFAULT 'medium',
      status TEXT NOT NULL DEFAULT 'accepted',
      created_from TEXT NOT NULL DEFAULT 'scout_handoff',
      origin_candidate_id TEXT NOT NULL DEFAULT '',
      criterion_ids_json TEXT NOT NULL DEFAULT '[]',
      sources_json TEXT NOT NULL DEFAULT '[]'
    ) STRICT;
    CREATE INDEX IF NOT EXISTS research_evidence_session_idx
      ON research_evidence(session_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS research_evidence_question_idx
      ON research_evidence(question_id, status);

    CREATE TABLE IF NOT EXISTS research_waves (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES research_sessions(id) ON DELETE CASCADE,
      wave_no INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      started_at TEXT NOT NULL DEFAULT '',
      completed_at TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'running',
      targets_json TEXT NOT NULL DEFAULT '[]',
      evaluation_json TEXT NOT NULL DEFAULT '{}',
      UNIQUE(session_id, wave_no)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS research_waves_session_idx
      ON research_waves(session_id, wave_no);

    CREATE TABLE IF NOT EXISTS research_scout_runs (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES research_sessions(id) ON DELETE CASCADE,
      wave_id TEXT NOT NULL REFERENCES research_waves(id) ON DELETE CASCADE,
      question_id TEXT NOT NULL REFERENCES research_questions(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL DEFAULT 'Investigator',
      status TEXT NOT NULL DEFAULT 'running',
      ledger_json TEXT NOT NULL DEFAULT '{}',
      decision_json TEXT NOT NULL DEFAULT '{}',
      handoff_markdown TEXT NOT NULL DEFAULT '',
      search_count INTEGER NOT NULL DEFAULT 0,
      fetch_count INTEGER NOT NULL DEFAULT 0,
      committed_candidate_ids_json TEXT NOT NULL DEFAULT '[]',
      committed_evidence_ids_json TEXT NOT NULL DEFAULT '[]',
      error_text TEXT NOT NULL DEFAULT ''
    ) STRICT;
    CREATE INDEX IF NOT EXISTS research_scout_runs_wave_idx
      ON research_scout_runs(wave_id, created_at);
    CREATE INDEX IF NOT EXISTS research_scout_runs_question_idx
      ON research_scout_runs(question_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS research_scout_runs_session_idx
      ON research_scout_runs(session_id, created_at);
  `);
  if (currentVersion < 8) {
    const evidenceColumns = db
      .prepare(`SELECT name FROM pragma_table_info('research_evidence')`)
      .all()
      .map((row) => String(row.name || ''));
    if (evidenceColumns.length > 0 && !evidenceColumns.includes('origin_candidate_id')) {
      db.exec(`ALTER TABLE research_evidence ADD COLUMN origin_candidate_id TEXT NOT NULL DEFAULT ''`);
    }
  }
  if (currentVersion < 9) {
    const researchColumns = db
      .prepare(`SELECT name FROM pragma_table_info('research_sessions')`)
      .all()
      .map((row) => String(row.name || ''));
    if (researchColumns.length > 0 && !researchColumns.includes('run_state')) {
      db.exec(`ALTER TABLE research_sessions ADD COLUMN run_state TEXT NOT NULL DEFAULT 'idle'`);
    }
    if (researchColumns.length > 0 && !researchColumns.includes('last_run_phase')) {
      db.exec(`ALTER TABLE research_sessions ADD COLUMN last_run_phase TEXT NOT NULL DEFAULT ''`);
    }
    if (researchColumns.length > 0 && !researchColumns.includes('last_error')) {
      db.exec(`ALTER TABLE research_sessions ADD COLUMN last_error TEXT NOT NULL DEFAULT ''`);
    }
  }
  if (currentVersion < 10) {
    const researchColumns = db
      .prepare(`SELECT name FROM pragma_table_info('research_sessions')`)
      .all()
      .map((row) => String(row.name || ''));
    if (researchColumns.length > 0 && !researchColumns.includes('conclusions_json')) {
      db.exec(`ALTER TABLE research_sessions ADD COLUMN conclusions_json TEXT NOT NULL DEFAULT '[]'`);
    }
  }
  if (currentVersion < 11) {
    const questionColumns = db
      .prepare(`SELECT name FROM pragma_table_info('research_questions')`)
      .all()
      .map((row) => String(row.name || ''));
    if (questionColumns.length > 0 && !questionColumns.includes('coverage_json')) {
      db.exec(`ALTER TABLE research_questions ADD COLUMN coverage_json TEXT NOT NULL DEFAULT '{}'`);
    }
    const evidenceColumns = db
      .prepare(`SELECT name FROM pragma_table_info('research_evidence')`)
      .all()
      .map((row) => String(row.name || ''));
    if (evidenceColumns.length > 0 && !evidenceColumns.includes('criterion_ids_json')) {
      db.exec(`ALTER TABLE research_evidence ADD COLUMN criterion_ids_json TEXT NOT NULL DEFAULT '[]'`);
    }
  }
  if (currentVersion < 12) {
    const evidenceColumns = db
      .prepare(`SELECT name FROM pragma_table_info('research_evidence')`)
      .all()
      .map((row) => String(row.name || ''));
    if (evidenceColumns.length > 0 && !evidenceColumns.includes('sources_json')) {
      db.exec(`ALTER TABLE research_evidence ADD COLUMN sources_json TEXT NOT NULL DEFAULT '[]'`);
    }
  }
  if (currentVersion < 13) {
    db.exec('CREATE INDEX IF NOT EXISTS research_scout_runs_session_idx ON research_scout_runs(session_id, created_at);');
  }
  if (currentVersion < 15) {
    // Preserve duplicate evidence and its provenance before releasing the conflicting link.
    db.exec(`
      CREATE TABLE IF NOT EXISTS research_evidence_candidate_conflicts (
        evidence_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, origin_candidate_id TEXT NOT NULL
      );
      INSERT OR IGNORE INTO research_evidence_candidate_conflicts
        SELECT id, session_id, origin_candidate_id FROM research_evidence
        WHERE origin_candidate_id <> '' AND rowid NOT IN (
          SELECT MIN(rowid) FROM research_evidence WHERE origin_candidate_id <> ''
          GROUP BY session_id, origin_candidate_id
        );
      UPDATE research_evidence SET origin_candidate_id = ''
        WHERE id IN (SELECT evidence_id FROM research_evidence_candidate_conflicts);
      CREATE UNIQUE INDEX IF NOT EXISTS research_evidence_candidate_idx
        ON research_evidence(session_id, origin_candidate_id) WHERE origin_candidate_id <> '';
    `);
  }
  if (currentVersion < 2) {
    db.exec(`
      DROP INDEX IF EXISTS sessions_project_updated_idx;
      DROP INDEX IF EXISTS ui_messages_id_idx;
      DROP INDEX IF EXISTS memory_review_retry_idx;
      DROP INDEX IF EXISTS memory_queue_list_idx;
      DROP INDEX IF EXISTS memory_queue_scope_idx;
      CREATE INDEX memory_queue_list_idx
        ON memory_queue_entries(bucket, day, created_at, id);
      CREATE INDEX memory_queue_scope_idx
        ON memory_queue_entries(bucket, scope, day, created_at, id);
    `);
  }
  if (currentVersion < 4) {
    const columns = db
      .prepare(`SELECT name FROM pragma_table_info('scrapbook_summary_jobs')`)
      .all()
      .map((row) => String(row.name || ''));
    if (columns.length > 0 && !columns.includes('error_text')) {
      db.exec(`
        ALTER TABLE scrapbook_summary_jobs
        ADD COLUMN error_text TEXT NOT NULL DEFAULT '';
      `);
    }
  }
  if (currentVersion < 5) {
    const columns = db
      .prepare(`SELECT name FROM pragma_table_info('scrapbook_entries')`)
      .all()
      .map((row) => String(row.name || ''));
    if (columns.length > 0 && !columns.includes('source_session_id')) {
      db.exec(`
        ALTER TABLE scrapbook_entries
        ADD COLUMN source_session_id TEXT NOT NULL DEFAULT '';
      `);
    }
    if (columns.length > 0 && !columns.includes('source_message_id')) {
      db.exec(`
        ALTER TABLE scrapbook_entries
        ADD COLUMN source_message_id TEXT NOT NULL DEFAULT '';
      `);
    }
    if (columns.length > 0 && !columns.includes('source_question_text')) {
      db.exec(`
        ALTER TABLE scrapbook_entries
        ADD COLUMN source_question_text TEXT NOT NULL DEFAULT '';
      `);
    }
  }
  if (currentVersion < 6) {
    const columns = db
      .prepare(`SELECT name FROM pragma_table_info('scrapbook_entries')`)
      .all()
      .map((row) => String(row.name || ''));
    if (columns.length > 0 && !columns.includes('sources_json')) {
      db.exec(`
        ALTER TABLE scrapbook_entries
        ADD COLUMN sources_json TEXT NOT NULL DEFAULT '[]';
      `);
    }
    if (columns.length > 0 && !columns.includes('artifacts_json')) {
      db.exec(`
        ALTER TABLE scrapbook_entries
        ADD COLUMN artifacts_json TEXT NOT NULL DEFAULT '{}';
      `);
    }
  }
}

function createProjectSchema(db, currentVersion = 0) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS project_metadata (
      key TEXT PRIMARY KEY,
      payload_json TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS indexed_files (
      file TEXT PRIMARY KEY,
      language TEXT NOT NULL DEFAULT '',
      size INTEGER NOT NULL DEFAULT 0,
      mtime_ms INTEGER NOT NULL DEFAULT 0,
      payload_json TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS indexed_symbols (
      symbol_id TEXT PRIMARY KEY,
      file TEXT NOT NULL REFERENCES indexed_files(file) ON DELETE CASCADE,
      name TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT '',
      start_line INTEGER NOT NULL DEFAULT 0,
      end_line INTEGER NOT NULL DEFAULT 0,
      payload_json TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS indexed_symbols_file_idx ON indexed_symbols(file, start_line);
    CREATE TABLE IF NOT EXISTS knowledge_graph_nodes (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      file TEXT NOT NULL DEFAULT '',
      graph_version TEXT NOT NULL,
      payload_json TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS knowledge_graph_nodes_file_idx
      ON knowledge_graph_nodes(file, type);
    CREATE TABLE IF NOT EXISTS knowledge_graph_edges (
      id TEXT PRIMARY KEY,
      source TEXT NOT NULL REFERENCES knowledge_graph_nodes(id) ON DELETE CASCADE,
      target TEXT NOT NULL REFERENCES knowledge_graph_nodes(id) ON DELETE CASCADE,
      relation TEXT NOT NULL,
      confidence TEXT NOT NULL,
      source_file TEXT NOT NULL DEFAULT '',
      graph_version TEXT NOT NULL,
      payload_json TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS knowledge_graph_edges_source_idx
      ON knowledge_graph_edges(source, relation);
    CREATE INDEX IF NOT EXISTS knowledge_graph_edges_target_idx
      ON knowledge_graph_edges(target, relation);
    CREATE TABLE IF NOT EXISTS change_operations (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      reverted_at TEXT,
      patch_path TEXT NOT NULL,
      payload_json TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS change_operations_session_idx
      ON change_operations(session_id, created_at DESC);
  `);
  if (currentVersion < 4) {
    db.exec(`
      DROP TABLE IF EXISTS indexed_search;
      DROP INDEX IF EXISTS indexed_files_language_idx;
      DROP INDEX IF EXISTS indexed_symbols_name_idx;
    `);
  }
}

function ensureMemoriesSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS memories (
      id TEXT PRIMARY KEY,
      scope TEXT NOT NULL,
      family TEXT NOT NULL,
      kind TEXT NOT NULL,
      semantic_key TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      lifecycle TEXT NOT NULL DEFAULT 'operational',
      confidence REAL NOT NULL DEFAULT 0.8,
      utility_score REAL NOT NULL DEFAULT 0.5,
      source TEXT NOT NULL DEFAULT '',
      source_session_id TEXT NOT NULL DEFAULT '',
      source_branch_id TEXT NOT NULL DEFAULT '',
      tool_name TEXT NOT NULL DEFAULT '',
      environment_key TEXT NOT NULL DEFAULT '',
      agent_role TEXT NOT NULL DEFAULT '*',
      expected_valid_days INTEGER,
      tags_json TEXT NOT NULL DEFAULT '[]',
      evidence_json TEXT NOT NULL DEFAULT '{}',
      hit_count INTEGER NOT NULL DEFAULT 0,
      success_count INTEGER NOT NULL DEFAULT 0,
      failure_count INTEGER NOT NULL DEFAULT 0,
      pinned INTEGER NOT NULL DEFAULT 0,
      confirmation_count INTEGER NOT NULL DEFAULT 0,
      access_count INTEGER NOT NULL DEFAULT 0,
      last_confirmed_at TEXT,
      last_accessed_at TEXT,
      revision INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_hit_at TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS memories_scope_updated_idx ON memories(scope, updated_at DESC);
    CREATE INDEX IF NOT EXISTS memories_family_idx ON memories(family, kind);
    CREATE INDEX IF NOT EXISTS memories_semantic_key_idx ON memories(semantic_key);
    CREATE INDEX IF NOT EXISTS memories_semantic_idx ON memories(scope, semantic_key);
    CREATE INDEX IF NOT EXISTS memories_tool_idx ON memories(tool_name, environment_key);
    CREATE INDEX IF NOT EXISTS memories_lifecycle_idx ON memories(lifecycle, updated_at DESC);
  `);
  const memoryColumns = new Set(db.prepare('PRAGMA table_info(memories)').all().map((row) => row.name));
  if (!memoryColumns.has('confirmation_count')) {
    db.exec('ALTER TABLE memories ADD COLUMN confirmation_count INTEGER NOT NULL DEFAULT 0');
  }
  if (!memoryColumns.has('last_confirmed_at')) {
    db.exec('ALTER TABLE memories ADD COLUMN last_confirmed_at TEXT');
  }
  if (!memoryColumns.has('revision')) {
    db.exec('ALTER TABLE memories ADD COLUMN revision INTEGER NOT NULL DEFAULT 1');
  }
  if (!memoryColumns.has('source_branch_id')) {
    db.exec("ALTER TABLE memories ADD COLUMN source_branch_id TEXT NOT NULL DEFAULT ''");
  }
  if (!memoryColumns.has('agent_role')) {
    db.exec("ALTER TABLE memories ADD COLUMN agent_role TEXT NOT NULL DEFAULT '*'");
  }
  if (!memoryColumns.has('expected_valid_days')) {
    db.exec('ALTER TABLE memories ADD COLUMN expected_valid_days INTEGER');
  }
  if (!memoryColumns.has('access_count')) {
    db.exec('ALTER TABLE memories ADD COLUMN access_count INTEGER NOT NULL DEFAULT 0');
    db.exec('UPDATE memories SET access_count = hit_count WHERE access_count = 0 AND hit_count > 0');
  }
  if (!memoryColumns.has('last_accessed_at')) {
    db.exec('ALTER TABLE memories ADD COLUMN last_accessed_at TEXT');
    db.exec('UPDATE memories SET last_accessed_at = last_hit_at WHERE last_accessed_at IS NULL AND last_hit_at IS NOT NULL');
  }
  const ftsColumns = (() => {
    try {
      return new Set(db.prepare('PRAGMA table_info(memory_fts)').all().map((row) => row.name));
    } catch {
      return new Set();
    }
  })();
  const ftsNeedsMigration = ftsColumns.size > 0 && !ftsColumns.has('search_text');
  if (ftsNeedsMigration) {
    db.exec('DROP TABLE IF EXISTS memory_fts');
  }
  db.exec(MEMORY_FTS_DDL);
  const ftsIncomplete = db.prepare('SELECT COUNT(*) AS n FROM memories').get().n !== db.prepare('SELECT COUNT(*) AS n FROM memory_fts').get().n;
  if (ftsNeedsMigration || ftsColumns.size === 0 || ftsIncomplete) {
    db.exec('DELETE FROM memory_fts');
    const insert = db.prepare('INSERT INTO memory_fts(id, search_text, raw_content, tool_name) VALUES (?, ?, ?, ?)');
    for (const row of db.prepare('SELECT id, summary, content, tool_name FROM memories').all()) {
      insertMemoryFtsRow(insert, row);
    }
  }
}

export function getGlobalDatabase({ create = true } = {}) {
  const filePath = path.join(getBaseConfigDir(), 'codemini.sqlite');
  if (!create && !fs.existsSync(filePath)) return null;
  return openDatabase(
    filePath,
    createGlobalSchema,
    GLOBAL_SCHEMA_VERSION
  );
}

export function getProjectDatabase(cwd = process.cwd(), { create = true } = {}) {
  const filePath = path.join(getProjectIndexDir(cwd), 'index.sqlite');
  if (!create && !fs.existsSync(filePath)) return null;
  return openDatabase(
    filePath,
    createProjectSchema,
    PROJECT_SCHEMA_VERSION
  );
}

export function closeProjectDatabasesUnderDir(rootDir) {
  if (!rootDir) return;
  const root = path.resolve(rootDir);
  for (const [filePath, db] of databases) {
    if (path.basename(filePath) !== 'index.sqlite') continue;
    const relative = path.relative(root, filePath);
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) continue;
    db.close();
    databases.delete(filePath);
  }
}

export function transaction(db, task) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = task();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function closeSqliteDatabasesForTests(rootDir = '') {
  const marker = rootDir ? path.basename(path.resolve(rootDir)).toLowerCase() : '';
  for (const [filePath, db] of [...databases]) {
    if (marker && !String(filePath).toLowerCase().includes(marker)) continue;
    try { db.close(); } catch { /* already closed by a parallel test */ }
    databases.delete(filePath);
  }
}

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MEMORY_DDL, MEMORY_SCHEMA_VERSION } from './schema.js';

/**
 * Open the memory database. One file is the single authoritative source.
 * `now` is injectable so tests can drive valid/transaction time.
 */
export function openMemoryDatabase(filePath = ':memory:', { now = () => Date.now() } = {}) {
  if (filePath !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
  const db = new DatabaseSync(filePath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
  `);
  db.exec(MEMORY_DDL);
  upgradeSchema(db);
  db.prepare(`INSERT INTO mem_meta(key, value) VALUES ('schema_version', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(String(MEMORY_SCHEMA_VERSION));
  return { db, now, filePath };
}

/** In-place upgrades for files created by earlier prototype builds. */
function upgradeSchema(db) {
  const factColumns = new Set(db.prepare('PRAGMA table_info(mem_facts)').all().map((column) => column.name));
  if (!factColumns.has('scope_pending')) db.exec('ALTER TABLE mem_facts ADD COLUMN scope_pending INTEGER NOT NULL DEFAULT 0');
  if (!factColumns.has('last_used_ms')) db.exec('ALTER TABLE mem_facts ADD COLUMN last_used_ms INTEGER');
  if (!factColumns.has('disputed')) db.exec('ALTER TABLE mem_facts ADD COLUMN disputed INTEGER NOT NULL DEFAULT 0');
  if (!factColumns.has('dispute_note')) db.exec("ALTER TABLE mem_facts ADD COLUMN dispute_note TEXT NOT NULL DEFAULT ''");
  const indexColumns = new Set(db.prepare('PRAGMA table_info(mem_index_state)').all().map((column) => column.name));
  if (indexColumns.has('vec_model')) db.exec('ALTER TABLE mem_index_state DROP COLUMN vec_model');
  db.exec('DROP TABLE IF EXISTS mem_vectors');
}

/** Serialized write transaction that also allocates a transaction-time id. */
export function writeTx(store, origin, task) {
  const { db } = store;
  if (db.isTransaction) throw new Error('memory: nested or leaked transaction');
  db.exec('BEGIN IMMEDIATE');
  try {
    const at = store.now();
    const tx = Number(db.prepare('INSERT INTO mem_tx(at_ms, origin) VALUES (?, ?)').run(at, origin).lastInsertRowid);
    const result = task({ tx, at });
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

/**
 * Every read through the access layer runs in its own short read transaction.
 * WAL pins a snapshot at the first read inside BEGIN, and COMMIT releases it,
 * so the next call always sees the latest committed state (deletes, revokes).
 * Refuses to run inside a caller's open transaction: that could be stale.
 */
export function freshRead(store, task) {
  const { db } = store;
  if (db.isTransaction) throw new Error('memory: refusing to read inside an existing transaction (stale snapshot)');
  db.exec('BEGIN DEFERRED');
  try {
    return task();
  } finally {
    if (db.isTransaction) db.exec('COMMIT');
  }
}

/** Latest committed transaction id whose time is <= at (for as-of queries). */
export function txAt(store, atMs) {
  const row = store.db.prepare('SELECT MAX(tx) AS tx FROM mem_tx WHERE at_ms <= ?').get(Number(atMs));
  return row?.tx == null ? 0 : Number(row.tx);
}

/** Prepared-statement cache that binds only the named parameters a statement uses. */
export function sql(store, text) {
  if (!store.statements) store.statements = new Map();
  let entry = store.statements.get(text);
  if (!entry) {
    const names = [...new Set([...text.matchAll(/(?<![:\w]):([a-zA-Z_]\w*)/g)].map((m) => m[1]))];
    entry = { statement: store.db.prepare(text), names };
    store.statements.set(text, entry);
  }
  const bind = (params = {}) => {
    const out = {};
    for (const name of entry.names) out[name] = params[name] === undefined ? null : params[name];
    return out;
  };
  return {
    get: (params) => entry.statement.get(bind(params)),
    all: (params) => entry.statement.all(bind(params)),
    run: (params) => entry.statement.run(bind(params))
  };
}

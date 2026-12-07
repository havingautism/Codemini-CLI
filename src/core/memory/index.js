// SQLite memory engine. Behind `memory.engine: 'sqlite'`; the legacy memory
// store stays the default. Lexical retrieval only (FTS5 + BM25); no vectors.
//
// Active scopes: the local user's personal scope and the current project.
// Retrieval defaults to [project, user]; project wins on conflict.

import path from 'node:path';
import { getProjectMemoryKey } from '../memory-store.js';
import { getBaseConfigDir } from '../paths.js';
import { createMemoryAccess, PURPOSES } from './access.js';
import { openMemoryDatabase, sql, writeTx } from './db.js';
import { createMemoryWorker } from './worker.js';
import { createMemoryWriter } from './writer.js';

export const MEMORY_ENGINES = Object.freeze(['legacy', 'sqlite']);
export const LOCAL_PRINCIPAL = 'user:local';
export const LOCAL_USER_SCOPE = Object.freeze({ type: 'user', id: 'local' });

export function resolveMemoryEngine(config = {}) {
  return config?.memory?.engine === 'sqlite' ? 'sqlite' : 'legacy';
}

export function defaultMemoryDatabasePath() {
  return path.join(getBaseConfigDir(), 'memory', 'memory.sqlite');
}

export function projectScopeFor(workspaceRoot = process.cwd(), projectAlias = '') {
  return { type: 'project', id: getProjectMemoryKey(workspaceRoot, projectAlias) };
}

/**
 * First use of a scope by the local user: make them owner and grant every
 * purpose once. Recorded in mem_meta so a later revoke is never undone by a
 * restart.
 */
export function bootstrapScope(store, writer, scope, { purposes = PURPOSES } = {}) {
  const key = `bootstrap:${scope.type}:${scope.id}`;
  const done = store.db.prepare('SELECT 1 FROM mem_meta WHERE key = ?').get(key);
  if (done) return false;
  const owner = sql(store, `SELECT 1 FROM mem_acl WHERE scope_type = :type AND scope_id = :id AND role = 'owner'
    AND revoked_tx IS NULL`).get({ type: scope.type, id: scope.id });
  if (!owner) writer.ensureOwner(scope);
  for (const purpose of purposes) writer.grantPurpose({ scope, purpose });
  writeTx(store, 'user', () => {
    store.db.prepare('INSERT OR IGNORE INTO mem_meta(key, value) VALUES (?, ?)').run(key, String(store.now()));
  });
  return true;
}

/** Returns null unless the flag is on, so callers can't use it by accident. */
export function createSqliteMemoryEngine({
  config = {}, filePath, store: sharedStore, principal = LOCAL_PRINCIPAL, workspaceRoot, projectAlias,
  userScope = LOCAL_USER_SCOPE, extractor, reviewer, reconciler, now, bootstrap = true
} = {}) {
  if (resolveMemoryEngine(config) !== 'sqlite') return null;
  const store = sharedStore || openMemoryDatabase(filePath || defaultMemoryDatabasePath(), { now });
  const project = workspaceRoot ? projectScopeFor(workspaceRoot, projectAlias ?? config?.memory?.project_alias ?? '') : null;
  const scopes = { user: userScope, ...(project ? { project } : {}) };
  const writer = createMemoryWriter(store, { principal });
  if (bootstrap && principal === LOCAL_PRINCIPAL) {
    for (const scope of Object.values(scopes)) bootstrapScope(store, writer, scope);
  }
  return {
    store,
    principal,
    scopes,
    access: createMemoryAccess(store, { principal, defaultScopes: [project, userScope].filter(Boolean) }),
    writer,
    worker: createMemoryWorker(store, { principal, extractor, reviewer, reconciler }),
    close: () => { if (!sharedStore) store.db.close(); }
  };
}

const runtimeStores = new Map();

/**
 * Process-wide engine for the runtime (Web, desktop, TUI, run, feishu). One
 * DatabaseSync per file; access/writer objects are cheap and per project.
 * Never caches results or read transactions: every access call is fresh.
 */
export function getRuntimeMemoryEngine({ config = {}, workspaceRoot = process.cwd(), filePath } = {}) {
  if (config?.memory?.enabled === false) return null;
  if (resolveMemoryEngine(config) !== 'sqlite') return null;
  const file = path.resolve(filePath || config?.memory?.sqlite?.path || defaultMemoryDatabasePath());
  let store = runtimeStores.get(file);
  if (!store) {
    store = openMemoryDatabase(file);
    runtimeStores.set(file, store);
  }
  return createSqliteMemoryEngine({ config, store, workspaceRoot });
}

export function closeRuntimeMemoryEngines() {
  for (const store of runtimeStores.values()) store.db.close();
  runtimeStores.clear();
}

export { createMemoryAccess, PURPOSES, preferProjectScope } from './access.js';
export { createMemoryWriter, MemoryConflictError, MemoryPermissionError, ACTIVE_SCOPE_TYPES, recordMemoryUse } from './writer.js';
export { createMemoryWorker } from './worker.js';
export { openMemoryDatabase } from './db.js';
export { admitCandidates, classifyScope } from './admission.js';
export { buildCoreSnapshot, planSnapshotRefresh } from './core-snapshot.js';
export { renderMarkdownView } from './markdown-view.js';
export { syncSkillsFromGit, listEffectiveSkills, loadEffectiveSkill, setSkillEnabled } from './skills.js';

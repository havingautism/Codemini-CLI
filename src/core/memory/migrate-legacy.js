// One-way import of the legacy memory store (memory-sqlite-store.js:
// `memories` in <config>/codemini.sqlite for user/global and in the
// project's index.sqlite for project) into the new schema.
//
// - Idempotent: mem_migrations maps (source, legacy id) -> fact id; reruns skip.
// - Non-destructive: legacy tables are only read. Before the first write the
//   target file is copied with VACUUM INTO, and the legacy rows are dumped as
//   JSON next to it.
// - Dry run: same plan, no writes, no backup.
// - Respects the new engine's state: content tombstoned in the target scope
//   is never re-imported, and content already present is linked, not copied.

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isSensitiveMemoryContent, normalizeMemoryText } from '../memory-policy.js';
import { IMPORT_KEY, normalizePersistentMemory, readJsonBucket } from '../memory-sqlite-store.js';
import { getBaseConfigDir, getMemoryDir, getProjectIndexDir, getProjectMemoryDir } from '../paths.js';
import { sql, writeTx } from './db.js';
import { contentHash } from './text.js';
import { insertFact, isTombstonedAnywhere } from './writer.js';

const KIND_TO_CATEGORY = { preference: 'preference', convention: 'decision', lesson: 'experience', note: 'domain' };

function targetScope(engine, legacyScope) {
  if (legacyScope === 'project') return engine.scopes.project || null;
  return engine.scopes.user; // user and global both become personal memory
}

function layerFor(row) {
  if (Number(row.pinned) === 1) return { layer: 'L0', pinned: true };
  if (row.lifecycle === 'longterm' && row.kind === 'preference') return { layer: 'L0', pinned: false };
  return { layer: 'L1', pinned: false };
}

/**
 * @param {object} engine  createSqliteMemoryEngine(...) result (scopes.user / scopes.project)
 * @param {{ source: string, rows: object[] }[]} sources  raw legacy `memories` rows
 */
export function planLegacyMigration(engine, sources) {
  const { store } = engine;
  const plan = [];
  const skipped = {};
  const skip = (reason) => { skipped[reason] = (skipped[reason] || 0) + 1; };
  const seen = new Set();
  for (const { source, rows } of sources) {
    for (const row of rows || []) {
      const legacyId = String(row.id);
      if (sql(store, 'SELECT 1 FROM mem_migrations WHERE source = :source AND legacy_id = :id').get({ source, id: legacyId })) {
        skip('already_migrated'); continue;
      }
      if (row.lifecycle === 'archived') { skip('archived'); continue; }
      const content = normalizeMemoryText(row.content);
      const summary = normalizeMemoryText(row.summary).slice(0, 120);
      if (!content) { skip('empty'); continue; }
      if (isSensitiveMemoryContent(`${summary} ${content}`)) { skip('sensitive'); continue; }
      const scope = targetScope(engine, row.scope);
      if (!scope) { skip('no_project_scope'); continue; }
      const hash = contentHash(content);
      const semanticKey = normalizeMemoryText(row.semantic_key).toLowerCase().slice(0, 120);
      if (isTombstonedAnywhere(store, Object.values(engine.scopes), hash, semanticKey)) { skip('tombstoned'); continue; }
      const existing = sql(store, `SELECT f.fact_id FROM mem_facts f JOIN mem_versions v ON v.fact_id = f.fact_id AND v.tx_to IS NULL
        WHERE f.scope_type = :type AND f.scope_id = :id AND f.status IN ('active','candidate') AND v.content_hash = :hash LIMIT 1`)
        .get({ type: scope.type, id: scope.id, hash });
      const dedupeKey = `${scope.type}:${scope.id}:${hash}`;
      const { layer, pinned } = layerFor(row);
      plan.push({
        source, legacyId, scope, content, summary, layer, pinned,
        category: KIND_TO_CATEGORY[row.kind] || 'domain',
        semanticKey: normalizeMemoryText(row.semantic_key).toLowerCase().slice(0, 120),
        confidence: Math.max(0, Math.min(1, Number(row.confidence) || 0.8)),
        validFromMs: Number.isFinite(Date.parse(row.created_at)) ? Date.parse(row.created_at) : null,
        // Same content twice in one run, or already in the new store: link only.
        linkTo: existing?.fact_id || (seen.has(dedupeKey) ? dedupeKey : null)
      });
      seen.add(dedupeKey);
    }
  }
  return { plan, skipped };
}

function backupTarget(store, backupDir, sources) {
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date(store.now()).toISOString().replace(/[:.]/g, '-');
  const dbBackup = path.join(backupDir, `memory-before-legacy-import-${stamp}.sqlite`);
  store.db.prepare('VACUUM INTO ?').run(dbBackup);
  const legacyDump = path.join(backupDir, `legacy-memories-${stamp}.json`);
  fs.writeFileSync(legacyDump, JSON.stringify(sources, null, 2));
  return { dbBackup, legacyDump };
}

/**
 * @returns {{ dryRun: boolean, migrated: number, linked: number, skipped: object, backup: object|null, items: object[] }}
 */
export function migrateLegacyMemories(engine, sources, { dryRun = false, backupDir = '' } = {}) {
  const { plan, skipped } = planLegacyMigration(engine, sources);
  const items = plan.map((item) => ({ source: item.source, legacyId: item.legacyId, scope: item.scope.type,
    layer: item.layer, category: item.category, action: item.linkTo ? 'link' : 'import' }));
  if (dryRun || plan.length === 0) {
    return { dryRun, migrated: 0, linked: 0, skipped, backup: null, items };
  }
  const backup = backupDir && engine.store.filePath !== ':memory:' ? backupTarget(engine.store, backupDir, sources) : null;
  let migrated = 0;
  let linked = 0;
  writeTx(engine.store, 'import', ({ tx, at }) => {
    const createdByKey = new Map();
    for (const item of plan) {
      let factId = item.linkTo && !item.linkTo.includes(':') ? item.linkTo : createdByKey.get(item.linkTo);
      if (factId) {
        linked += 1;
      } else {
        const created = insertFact(engine.store, {
          tx, at, actor: 'system:legacy-import', origin: 'import', scope: item.scope, category: item.category,
          layer: item.layer, pinned: item.pinned, status: 'active', semanticKey: item.semanticKey,
          content: item.content, summary: item.summary, epistemic: 'fact', confidence: item.confidence,
          source: { kind: 'import', ref: `${item.source}:${item.legacyId}` },
          evidence: [{ kind: 'import', ref: `${item.source}:${item.legacyId}` }],
          validFromMs: item.validFromMs ?? at
        });
        factId = created.factId;
        createdByKey.set(`${item.scope.type}:${item.scope.id}:${contentHash(item.content)}`, factId);
        migrated += 1;
      }
      sql(engine.store, `INSERT INTO mem_migrations(source, legacy_id, fact_id, tx) VALUES (:source, :id, :factId, :tx)`)
        .run({ source: item.source, id: item.legacyId, factId, tx });
    }
  });
  return { dryRun: false, migrated, linked, skipped, backup, items };
}

async function previewLegacySource(dbPath, jsonBuckets, projectKey) {
  let rows = [];
  let imported = false;
  if (fs.existsSync(dbPath)) {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const hasTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
      if (hasTable.get('memories')) rows = db.prepare('SELECT * FROM memories').all();
      imported = Boolean(hasTable.get('schema_meta') && db.prepare('SELECT 1 FROM schema_meta WHERE key = ?').get(IMPORT_KEY));
    } finally {
      db.close();
    }
  }
  if (imported) return rows.sort(compareLegacyRows);
  const byId = new Map(rows.map((row) => [row.id, row]));
  for (const { file, scope } of jsonBuckets) {
    const { items } = await readJsonBucket(file);
    for (const raw of items) {
      const item = normalizePersistentMemory(raw, scope, projectKey);
      if (!item.content) continue;
      byId.set(item.id, {
        ...item, pinned: Number(item.pinned), created_at: byId.get(item.id)?.created_at || item.createdAt,
        semantic_key: item.semanticKey,
      });
    }
  }
  return [...byId.values()].sort(compareLegacyRows);
}

function compareLegacyRows(left, right) {
  return String(left.created_at).localeCompare(String(right.created_at)) || String(left.id).localeCompare(String(right.id));
}

/** Read the legacy store for this workspace and migrate it. */
export async function migrateLegacyMemoryStore(engine, { workspaceRoot = process.cwd(), dryRun = false, backupDir } = {}) {
  const { getProjectMemoryKey } = await import('../memory-store.js');
  if (dryRun) {
    const globalRows = await previewLegacySource(path.join(getBaseConfigDir(), 'codemini.sqlite'),
      ['user', 'global'].map((scope) => ({ scope, file: path.join(getMemoryDir(), `${scope}.json`) })));
    const sources = [{ source: 'legacy-global', rows: globalRows }];
    if (engine.scopes.project) {
      const projectKey = getProjectMemoryKey(workspaceRoot);
      const dir = getProjectMemoryDir(workspaceRoot);
      const names = await fs.promises.readdir(dir).catch((error) => {
        if (error.code === 'ENOENT') return [];
        throw error;
      });
      const buckets = names.filter((name) => name.endsWith('.json'))
        .map((name) => ({ scope: 'project', file: path.join(dir, name) }));
      const rows = await previewLegacySource(path.join(getProjectIndexDir(workspaceRoot), 'index.sqlite'), buckets, projectKey);
      sources.push({ source: `legacy-project:${projectKey}`, rows });
    }
    return migrateLegacyMemories(engine, sources, { dryRun });
  }
  const { ensurePersistentMemoryImported } = await import('../memory-sqlite-store.js');
  const { getGlobalDatabase, getProjectDatabase } = await import('../sqlite-database.js');
  // Pull pre-SQLite JSON memories into the legacy tables first (legacy's own idempotent import).
  await ensurePersistentMemoryImported({ workspaceRoot }).catch(() => {});
  const sources = [];
  const globalDb = getGlobalDatabase({ create: false });
  if (globalDb) sources.push({ source: 'legacy-global', rows: globalDb.prepare('SELECT * FROM memories ORDER BY created_at, id').all() });
  if (engine.scopes.project) {
    const projectDb = getProjectDatabase(workspaceRoot, { create: false });
    if (projectDb) {
      sources.push({
        source: `legacy-project:${getProjectMemoryKey(workspaceRoot)}`,
        rows: projectDb.prepare('SELECT * FROM memories ORDER BY created_at, id').all()
      });
    }
  }
  const dir = backupDir || path.join(path.dirname(engine.store.filePath || '.'), 'backups');
  return migrateLegacyMemories(engine, sources.map((entry) => ({ ...entry, rows: entry.rows.map((row) => ({ ...row })) })),
    { dryRun, backupDir: dir });
}

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { closeSqliteDatabasesForTests, getGlobalDatabase } from '../src/core/sqlite-database.js';
import { closeRuntimeMemoryEngines } from '../src/core/memory/index.js';
import { captureExplicitMemory, commitForkMemoryCandidates, getRuntimeMemoryEngine } from '../src/core/memory/runtime.js';
import { getBuiltinTools } from '../src/core/tools.js';

const SQLITE = { memory: { enabled: true, sqlite: { auto_migrate: false } } };

async function withHome(t) {
  closeSqliteDatabasesForTests();
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-legacy-inbox-'));
  const project = path.join(home, 'repo');
  await fs.mkdir(project, { recursive: true });
  process.env.CODEMINI_GLOBAL_DIR = path.join(home, 'global');
  t.after(async () => {
    closeRuntimeMemoryEngines();
    closeSqliteDatabasesForTests();
    if (previous === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous;
    await fs.rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  });
  return { home, project };
}

const queueRows = () => {
  try { return getGlobalDatabase().prepare('SELECT COUNT(*) n FROM memory_queue_entries').get().n; } catch { return 0; }
};
const facts = (engine) => engine.store.db.prepare(`SELECT f.fact_id, f.scope_type, f.status, v.content FROM mem_facts f
  JOIN mem_versions v ON v.fact_id = f.fact_id AND v.tx_to IS NULL AND v.valid_to_ms IS NULL WHERE f.layer <> 'L2'`).all();

async function* walk(dir) {
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (/\.(js|jsx|mjs|cjs)$/.test(entry.name)) yield full;
  }
}

test('no source file writes to or reads the legacy memory inbox (memory_queue_entries)', async () => {
  const root = new URL('../', import.meta.url).pathname;
  const offenders = [];
  for (const base of ['src', 'codemini-web/server.js', 'desktop']) {
    const target = path.join(root, base);
    const stat = await fs.stat(target).catch(() => null);
    if (!stat) continue;
    const files = stat.isDirectory() ? walk(target) : [target];
    for await (const file of files) {
      const text = await fs.readFile(file, 'utf8');
      if (/memory_queue_entries|memory-queue-sqlite-store|captureToInbox|listInbox\b|commitForkMemoryCandidates\b.*memory-store|runDreamConsolidation/.test(text)
        && !/crew/i.test(path.basename(file))) offenders.push(path.relative(root, file));
    }
  }
  // sqlite-database.js only declares the table (CREATE TABLE IF NOT EXISTS) so existing user DBs keep it.
  assert.deepEqual(offenders.filter((f) => f !== 'src/core/sqlite-database.js'), []);
});

test('explicit Capture stores an active SQLite fact and writes nothing to the legacy queue', async (t) => {
  const { project } = await withHome(t);
  const saved = captureExplicitMemory({ summary: 'User prefers tabs over spaces.', config: SQLITE, workspaceRoot: project });
  assert.ok(saved.factId);
  const engine = getRuntimeMemoryEngine({ config: SQLITE, workspaceRoot: project });
  const rows = facts(engine);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'active');
  assert.match(rows[0].content, /tabs over spaces/);
  assert.equal(queueRows(), 0);
});

test('explicit Capture is a no-op when memory is disabled', async (t) => {
  const { project } = await withHome(t);
  const saved = captureExplicitMemory({ summary: 'x y z', config: { memory: { enabled: false } }, workspaceRoot: project });
  assert.equal(saved.skipped, true);
});

test('fork join stores branch proposals as candidate facts in SQLite, deduplicated, and never in the legacy queue', async (t) => {
  const { project } = await withHome(t);
  const result = commitForkMemoryCandidates({
    sessionId: 'sess-1', config: SQLITE, workspaceRoot: project,
    candidates: [
      { scope: 'project', kind: 'note', content: 'Tests run with npm test in this repo.', sourceBranchId: 'b1', agentRole: 'explorer' },
      { scope: 'project', kind: 'note', content: 'Tests run with npm test in this repo.', sourceBranchId: 'b2' },
      { scope: 'user', kind: 'preference', content: 'The user prefers concise answers.' }
    ]
  });
  assert.equal(result.joined, 2);
  assert.equal(result.stored, 2);
  const engine = getRuntimeMemoryEngine({ config: SQLITE, workspaceRoot: project });
  const rows = facts(engine);
  assert.equal(rows.length, 2);
  assert.ok(rows.every((row) => row.status === 'candidate'), 'fork proposals wait for reflection');
  assert.equal(queueRows(), 0);
  // rerun is idempotent
  commitForkMemoryCandidates({ sessionId: 'sess-1', config: SQLITE, workspaceRoot: project,
    candidates: [{ scope: 'user', kind: 'preference', content: 'The user prefers concise answers.' }] });
  assert.equal(facts(engine).length, 2);
});

test('fork save_memory without a branch sink stores nothing anywhere', async (t) => {
  const { project } = await withHome(t);
  const { handlers } = getBuiltinTools({ workspaceRoot: project, config: { ...SQLITE, memory: { ...SQLITE.memory, candidate_writes: true } } });
  const result = await handlers.save_memory({ scope: 'project', kind: 'note', content: 'Branch-only observation about tsx' });
  assert.equal(result.ok, false);
  const engine = getRuntimeMemoryEngine({ config: SQLITE, workspaceRoot: project });
  assert.equal(facts(engine).length, 0);
  assert.equal(queueRows(), 0);
});

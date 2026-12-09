import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { closeSqliteDatabasesForTests } from '../src/core/sqlite-database.js';
import { closeRuntimeMemoryEngines } from '../src/core/memory/index.js';
import { captureExplicitMemory, commitForkMemoryCandidates, getRuntimeMemoryEngine } from '../src/core/memory/runtime.js';
import { getBuiltinTools } from '../src/core/tools.js';

const SQLITE = { memory: { enabled: true, sqlite: { auto_migrate: false } } };

async function withHome(t) {
  closeSqliteDatabasesForTests();
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-dup-save-'));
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
  return { project, engine: () => getRuntimeMemoryEngine({ config: SQLITE, workspaceRoot: project }) };
}

const rows = (engine) => engine.store.db.prepare(`SELECT f.fact_id, f.scope_type, f.status, f.confirm_count FROM mem_facts f
  JOIN mem_versions v ON v.fact_id = f.fact_id AND v.tx_to IS NULL AND v.valid_to_ms IS NULL WHERE f.layer <> 'L2'`).all().map((r) => ({ ...r }));

test('Capture twice with identical text (and case/whitespace variants) keeps one fact, no invalidated copy', async (t) => {
  const { project, engine } = await withHome(t);
  const text = 'The user wants commit messages written in the imperative mood.';
  const a = captureExplicitMemory({ summary: text, scope: 'user', config: SQLITE, workspaceRoot: project });
  const b = captureExplicitMemory({ summary: text, scope: 'user', config: SQLITE, workspaceRoot: project });
  const c = captureExplicitMemory({ summary: `  ${text.toLowerCase()}  `, scope: 'user', config: SQLITE, workspaceRoot: project });
  assert.equal(a.factId, b.factId);
  assert.equal(a.factId, c.factId);
  const all = rows(engine());
  assert.equal(all.length, 1);
  assert.equal(all[0].status, 'active');
});

test('save_memory with identical content is idempotent; same text in another scope is a separate fact', async (t) => {
  const { project, engine } = await withHome(t);
  const tools = getBuiltinTools({ workspaceRoot: project, config: SQLITE });
  const a = await tools.handlers.save_memory({ scope: 'user', content: 'The user prefers concise answers.' });
  const b = await tools.handlers.save_memory({ scope: 'user', content: 'The user prefers concise answers.' });
  assert.equal(a.fact_id, b.fact_id);
  const p = await tools.handlers.save_memory({ scope: 'project', content: 'The user prefers concise answers.' });
  assert.notEqual(p.fact_id, a.fact_id);
  assert.equal(rows(engine()).length, 2);
});

test('a fork-join candidate identical to an existing active fact creates no duplicate and does not demote it', async (t) => {
  const { project, engine } = await withHome(t);
  const tools = getBuiltinTools({ workspaceRoot: project, config: SQLITE });
  const a = await tools.handlers.save_memory({ scope: 'project', content: 'Run lint with npm run lint before committing.' });
  commitForkMemoryCandidates({ sessionId: 's1', config: SQLITE, workspaceRoot: project,
    candidates: [{ scope: 'project', content: 'Run lint with npm run lint before committing.' }] });
  const all = rows(engine());
  assert.equal(all.length, 1);
  assert.equal(all[0].fact_id, a.fact_id);
  assert.equal(all[0].status, 'active');
});

test('an explicit save of a staged candidate accepts it (candidate -> active) without a new row', async (t) => {
  const { project, engine } = await withHome(t);
  commitForkMemoryCandidates({ sessionId: 's1', config: SQLITE, workspaceRoot: project,
    candidates: [{ scope: 'project', content: 'Integration tests live in tests/integration.' }] });
  assert.equal(rows(engine())[0].status, 'candidate');
  const tools = getBuiltinTools({ workspaceRoot: project, config: SQLITE });
  const saved = await tools.handlers.save_memory({ scope: 'project', content: 'Integration tests live in tests/integration.' });
  const all = rows(engine());
  assert.equal(all.length, 1);
  assert.equal(all[0].fact_id, saved.fact_id);
  assert.equal(all[0].status, 'active');
});

test('content the user forgot can still be saved again explicitly (explicit-save rule unchanged)', async (t) => {
  const { project, engine } = await withHome(t);
  const tools = getBuiltinTools({ workspaceRoot: project, config: SQLITE });
  const a = await tools.handlers.save_memory({ scope: 'user', content: 'The user prefers dark mode.' });
  await tools.handlers.forget_memory({ id: a.fact_id });
  const b = await tools.handlers.save_memory({ scope: 'user', content: 'The user prefers dark mode.' });
  assert.notEqual(b.fact_id, a.fact_id);
  const statuses = rows(engine()).map((r) => r.status).sort();
  assert.deepEqual(statuses, ['active', 'deleted']);
});

test('duplicate save only confirms on independent evidence (0012)', async (t) => {
  const { project, engine } = await withHome(t);
  const e = engine();
  const a = e.writer.save({ scope: e.scopes.user, content: 'The user likes tabs.', evidence: [{ ref: 'msg:1' }] });
  e.writer.save({ scope: e.scopes.user, content: 'The user likes tabs.', evidence: [{ ref: 'msg:1' }] });
  const count = () => e.store.db.prepare('SELECT confirm_count FROM mem_facts WHERE fact_id = ?').get(a.factId).confirm_count;
  const before = count();
  e.writer.save({ scope: e.scopes.user, content: 'The user likes tabs.', evidence: [{ ref: 'msg:2' }] });
  assert.equal(count(), before + 1);
  assert.equal(rows(e).length, 1);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { getBuiltinTools } from '../src/core/tools.js';
import { closeSqliteDatabasesForTests, getGlobalDatabase, getProjectDatabase } from '../src/core/sqlite-database.js';
import { normalizePersistentMemory, upsertMemory } from '../src/core/memory-sqlite-store.js';
import { closeRuntimeMemoryEngines, createSqliteMemoryEngine, openMemoryDatabase } from '../src/core/memory/index.js';
import { getRuntimeMemoryEngine, kickMemoryWorker, recallSqliteMemory, reviewSessionIntoSqlite } from '../src/core/memory/runtime.js';
import { migrateLegacyMemories, migrateLegacyMemoryStore } from '../src/core/memory/migrate-legacy.js';
import { SQLITE_MEMORY_TOOL_DEFINITIONS } from '../src/core/memory/tools.js';

const SQLITE = { memory: { enabled: true, sqlite: { auto_migrate: false } } };

async function withHome(t) {
  closeSqliteDatabasesForTests();
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-memrt-'));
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

function toolsFor(config, workspaceRoot) {
  const tools = getBuiltinTools({ workspaceRoot, config });
  const call = async (name, args) => tools.handlers[name](args, {});
  return { tools, call };
}

test('sqlite engine swaps the memory tools and keeps their definitions stable', async (t) => {
  const { project } = await withHome(t);
  const a = getBuiltinTools({ workspaceRoot: project, config: SQLITE });
  const b = getBuiltinTools({ workspaceRoot: project, config: SQLITE });
  const names = a.definitions.map((def) => def.function?.name);
  for (const name of ['memory_search', 'memory_read', 'session_search']) assert.ok(names.includes(name), name);
  for (const name of ['search_memory', 'list_memory', 'dream_consolidate']) {
    assert.ok(!names.includes(name) && !a.deferredDefinitions[name] && !a.handlers[name], name);
  }
  assert.equal(a.deferredDefinitions.save_memory.function.description.startsWith('Save a durable fact'), true);
  assert.equal(JSON.stringify(a.definitions), JSON.stringify(b.definitions));
  assert.ok(JSON.stringify(SQLITE_MEMORY_TOOL_DEFINITIONS).length < 2400, 'compact tool schemas');
  const legacy = getBuiltinTools({ workspaceRoot: project, config: { memory: { engine: 'legacy' } } });
  assert.deepEqual(legacy.definitions, a.definitions);
});

const allMemoryToolNames = [
  'save_memory', 'forget_memory', 'list_memory', 'search_memory', 'dream_consolidate',
  'memory_search', 'memory_read', 'session_search',
];
const offeredMemoryTools = (bundle) => {
  const names = new Set([
    ...bundle.definitions.map((def) => def.function?.name || def.name),
    ...Object.keys(bundle.deferredDefinitions || {}),
    ...Object.keys(bundle.handlers || {}),
  ]);
  return allMemoryToolNames.filter((name) => names.has(name));
};

test('memory.enabled=false registers no memory tools with or without the obsolete engine setting', async (t) => {
  const { project } = await withHome(t);
  for (const engine of [undefined, 'legacy']) {
    const off = getBuiltinTools({
      workspaceRoot: project,
      config: { memory: { enabled: false, engine, sqlite: { auto_migrate: false } } },
    });
    assert.deepEqual(offeredMemoryTools(off), [], engine);
    const on = getBuiltinTools({
      workspaceRoot: project,
      config: { memory: { enabled: true, engine, sqlite: { auto_migrate: false } } },
    });
    assert.ok(offeredMemoryTools(on).includes('save_memory'), engine);
    assert.ok(offeredMemoryTools(on).includes('memory_search'));
    assert.ok(!offeredMemoryTools(on).includes('search_memory'));
  }
});

test('tools: save, search, read, forget and revoke take effect on the next call', async (t) => {
  const { project } = await withHome(t);
  const { call } = toolsFor(SQLITE, project);
  const engine = getRuntimeMemoryEngine({ config: SQLITE, workspaceRoot: project });
  const saved = await call('save_memory', { content: '我喜欢先给结论再给证据' });
  assert.equal(saved.scope, 'user');
  const conv = await call('save_memory', { content: 'Tests live in tests/ and run with node --test' });
  assert.equal(conv.scope, 'project');
  await kickMemoryWorker(engine);

  const hits = await call('memory_search', { query: '结论' });
  assert.deepEqual(hits.items.map((item) => item.fact_id), [saved.fact_id]);
  assert.equal((await call('memory_search', { query: 'node test', scope: 'user' })).items.length, 0);
  assert.equal((await call('memory_search', { query: 'node test', scope: 'project' })).items.length, 1);

  const before = Date.now();
  engine.writer.update({ factId: saved.fact_id, expectedRevision: 1, content: '我喜欢先给结论，再给证据和链接' });
  assert.match((await call('memory_read', { fact_id: saved.fact_id })).item.content, /链接/);
  assert.doesNotMatch((await call('memory_read', { fact_id: saved.fact_id, as_of: new Date(before - 1).toISOString() })).item?.content || '', /链接/);
  assert.equal((await call('memory_read', { fact_id: saved.fact_id, history: true })).versions.length >= 2, true);

  // Delete: gone on the next call although the FTS row is still there.
  await call('forget_memory', { id: saved.fact_id });
  assert.equal(engine.store.db.prepare('SELECT COUNT(*) AS n FROM mem_index_state').get().n >= 1, true);
  assert.deepEqual((await call('memory_search', { query: '结论' })).items, []);
  assert.equal((await call('memory_read', { fact_id: saved.fact_id })).item, null);

  // Revoke retrieval on the project scope: next search is empty; re-grant restores.
  engine.writer.revokePurpose({ scope: engine.scopes.project, purpose: 'retrieval' });
  assert.deepEqual((await call('memory_search', { query: 'node test' })).items, []);
  engine.writer.grantPurpose({ scope: engine.scopes.project, purpose: 'retrieval' });
  assert.equal((await call('memory_search', { query: 'node test' })).items.length, 1);
});

test('scopes: only user and project are active; project wins on conflict; unclear scope waits', async (t) => {
  const { project } = await withHome(t);
  const engine = getRuntimeMemoryEngine({ config: SQLITE, workspaceRoot: project });
  assert.throws(() => engine.writer.ensureOwner({ type: 'team', id: 'core' }), /disabled/);
  assert.throws(() => engine.writer.save({ scope: { type: 'agent', id: 'x' }, content: 'agent private note' }), /disabled/);

  const user = engine.writer.save({ scope: engine.scopes.user, semanticKey: 'style:indent', content: 'indent with tabs everywhere' });
  const proj = engine.writer.save({ scope: engine.scopes.project, semanticKey: 'style:indent', content: 'indent with two spaces in this repo' });
  await kickMemoryWorker(engine);
  const hits = engine.access.search('indent', { k: 5 });
  assert.deepEqual(hits.map((item) => item.factId), [proj.factId]);
  // Asking for the user scope alone still shows the personal preference.
  assert.deepEqual(engine.access.search('indent', { k: 5, scopes: [engine.scopes.user] }).map((item) => item.factId), [user.factId]);

  const { call } = toolsFor(SQLITE, project);
  const pending = await call('save_memory', { content: 'I prefer that this repo keeps fixtures under tests/fixtures/' });
  assert.equal(pending.pending_scope, true);
  await kickMemoryWorker(engine);
  assert.deepEqual((await call('memory_search', { query: 'fixtures' })).items, []);
  engine.writer.resolveScope({ factId: pending.fact_id, scope: engine.scopes.project });
  await kickMemoryWorker(engine);
  assert.equal((await call('memory_search', { query: 'fixtures' })).items[0].fact_id, pending.fact_id);
});

test('automatic recall expands developer terms, filters weak matches and respects revocation', async (t) => {
  const { project } = await withHome(t);
  const engine = getRuntimeMemoryEngine({ config: SQLITE, workspaceRoot: project });
  const save = (content) => engine.writer.save({ scope: engine.scopes.project, layer: 'L1', content });
  const build = save('Build artifacts with esbuild.');
  const member = save('会员头像大小限制为 2MB。');
  const timeout = save('超时后按指数退避重试。');
  await engine.worker.drain();
  const recall = (query, query_expansion = true) => recallSqliteMemory({
    workspaceRoot: project, query, config: { memory: { ...SQLITE.memory, retrieval: { query_expansion } } },
  })?.inject.retrieved.map((r) => r.id) ?? [];
  assert.deepEqual(recall('如何编译？'), [build.factId]);
  assert.deepEqual(recall('如何编译？', false), []);
  assert.deepEqual(recall('超时', false), [timeout.factId]);
  assert.deepEqual(recall('周末会下雪吗？'), []);
  assert.deepEqual(recall('字体大小是多少？'), []);
  assert.deepEqual(engine.access.search('会').map((r) => r.factId), [member.factId]);
  engine.writer.revokePurpose({ scope: engine.scopes.project, purpose: 'retrieval' });
  assert.deepEqual(recall('如何编译？'), []);
});

test('another project cannot see this project memory', async (t) => {
  const { home, project } = await withHome(t);
  const other = path.join(home, 'other');
  await fs.mkdir(other);
  const engine = getRuntimeMemoryEngine({ config: SQLITE, workspaceRoot: project });
  engine.writer.save({ scope: engine.scopes.project, content: 'deploy with the blue-green script' });
  await kickMemoryWorker(engine);
  const otherEngine = getRuntimeMemoryEngine({ config: SQLITE, workspaceRoot: other });
  assert.deepEqual(otherEngine.access.search('deploy', { k: 5 }), []);
  assert.equal(engine.access.search('deploy', { k: 5 }).length, 1);
});

test('session review writes L2 records and extracts through admission (LLM output is untrusted)', async (t) => {
  const { project } = await withHome(t);
  const messages = [
    { role: 'user', content: '以后回复都先给结论，我比较喜欢这样' },
    { role: 'assistant', content: '好的' },
    { role: 'tool', content: 'npm test: 412 passing; vitest is not installed in this repo' },
    { role: 'user', content: 'src/core/memory/ 下的模块都只走 access.js 读取' }
  ];
  const complete = async ({ messages: prompt }) => {
    assert.match(prompt[0].content, /durable memory candidates/);
    return { text: JSON.stringify({ candidates: [
      { category: 'preference', content: '回复先给结论', epistemic: 'fact', confidence: 0.9, evidence_indices: [0] },
      { category: 'decision', content: 'src/core/memory/ modules read only through access.js', epistemic: 'fact', confidence: 0.9, evidence_indices: [3] },
      { category: 'domain', content: 'The assistant thinks the user likes vim', epistemic: 'fact', confidence: 0.99, evidence_indices: [1] },
      { category: 'preference', content: 'api key is sk-abcdefghijklmnopqrstuvwx', epistemic: 'fact', evidence_indices: [0] }
    ] }) };
  };
  const session = { id: 's-review', projectDir: project };
  const report = await reviewSessionIntoSqlite({ session, messages, config: SQLITE, complete });
  assert.equal(report.stored, 3);
  const engine = getRuntimeMemoryEngine({ config: SQLITE, workspaceRoot: project });
  await kickMemoryWorker(engine);
  const facts = engine.store.db.prepare(`SELECT f.scope_type, f.status, v.epistemic, v.content FROM mem_facts f
    JOIN mem_versions v ON v.fact_id = f.fact_id AND v.tx_to IS NULL WHERE f.origin = 'worker' ORDER BY v.content`).all();
  // "The assistant thinks ..." is about the assistant, not the user: rejected as meta.
  assert.deepEqual(facts.map((row) => [row.scope_type, row.status, row.epistemic]), [
    ['project', 'active', 'fact'],
    ['user', 'active', 'fact']
  ]);
  assert.equal(engine.access.sessionSearch('vitest', { k: 5, scopes: [engine.scopes.project] }).length, 1);

  // Re-review is idempotent.
  const again = await reviewSessionIntoSqlite({ session, messages, config: SQLITE, complete });
  assert.equal(again.stored, 0);
  assert.equal(again.queued, false);
});

function legacyRow(overrides) {
  return {
    id: overrides.id, scope: 'user', family: 'personal', kind: 'preference', semantic_key: '', content: '', summary: '',
    lifecycle: 'longterm', confidence: 0.9, pinned: 0, created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z',
    ...overrides
  };
}

test('migration: dry run, backup, idempotent rerun, tombstones respected', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-memmig-'));
  const store = openMemoryDatabase(path.join(dir, 'memory.sqlite'));
  t.after(async () => {
    store.db.close();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  });
  const engine = createSqliteMemoryEngine({ config: SQLITE, store, workspaceRoot: path.join(dir, 'repo') });
  const sources = [
    { source: 'legacy-global', rows: [
      legacyRow({ id: 'u1', content: 'Prefers concise answers', pinned: 1 }),
      legacyRow({ id: 'g1', scope: 'global', kind: 'convention', lifecycle: 'operational', content: 'Use conventional commits' }),
      legacyRow({ id: 'u2', content: 'Old archived thing', lifecycle: 'archived' }),
      legacyRow({ id: 'u3', content: 'token = ghp_abcdefghijklmnopqrstuvwxyz0123' }),
      legacyRow({ id: 'u4', content: 'Prefers concise answers' })
    ] },
    { source: 'legacy-project:repo', rows: [
      legacyRow({ id: 'p1', scope: 'project', kind: 'lesson', lifecycle: 'operational', content: 'Kylin needs bwrap for the sandbox' })
    ] }
  ];
  const dry = migrateLegacyMemories(engine, sources, { dryRun: true, backupDir: path.join(dir, 'backups') });
  assert.equal(dry.items.length, 4);
  assert.deepEqual(dry.skipped, { archived: 1, sensitive: 1 });
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM mem_facts').get().n, 0);
  assert.equal(fsSync.existsSync(path.join(dir, 'backups')), false);

  const real = migrateLegacyMemories(engine, sources, { backupDir: path.join(dir, 'backups') });
  assert.equal(real.migrated, 3);
  assert.equal(real.linked, 1);
  assert.ok(fsSync.existsSync(real.backup.dbBackup) && fsSync.existsSync(real.backup.legacyDump));
  const core = engine.access.listCore();
  assert.deepEqual(core.map((item) => item.content), ['Prefers concise answers']);
  assert.equal(store.db.prepare("SELECT pinned FROM mem_facts WHERE layer = 'L0'").get().pinned, 1);
  await engine.worker.drain();
  assert.equal(engine.access.search('bwrap', { k: 5 })[0].category, 'experience');

  const rerun = migrateLegacyMemories(engine, sources, { backupDir: path.join(dir, 'backups') });
  assert.equal(rerun.migrated, 0);
  assert.equal(rerun.skipped.already_migrated, 4);

  // Deleted in the new engine, then a fresh legacy id with the same content: not resurrected.
  engine.writer.remove({ factId: core[0].factId });
  const resurrect = migrateLegacyMemories(engine, [{ source: 'legacy-global', rows: [legacyRow({ id: 'u9', content: 'Prefers concise answers' })] }]);
  assert.equal(resurrect.migrated, 0);
  assert.equal(resurrect.skipped.tombstoned, 1);
});

test('migration reads the real legacy store (user/global + project databases)', async (t) => {
  const { project } = await withHome(t);
  const globalDb = getGlobalDatabase();
  upsertMemory(globalDb, normalizePersistentMemory({ content: 'Reply in Chinese by default', kind: 'preference' }, 'user'));
  const projectDb = getProjectDatabase(project);
  upsertMemory(projectDb, normalizePersistentMemory({ content: 'Run npm test before handoff', kind: 'convention' }, 'project'));
  const engine = getRuntimeMemoryEngine({ config: SQLITE, workspaceRoot: project });
  const dry = await migrateLegacyMemoryStore(engine, { workspaceRoot: project, dryRun: true });
  assert.equal(dry.items.length, 2);
  const report = await migrateLegacyMemoryStore(engine, { workspaceRoot: project });
  assert.equal(report.migrated, 2);
  assert.ok(fsSync.existsSync(report.backup.dbBackup));
  // Legacy rows are untouched.
  assert.equal(globalDb.prepare('SELECT COUNT(*) AS n FROM memories').get().n, 1);
  await kickMemoryWorker(engine);
  assert.equal(engine.access.search('npm test', { k: 5 })[0].scope.type, 'project');
  assert.equal(engine.access.search('Chinese', { k: 5 })[0].scope.type, 'user');
  assert.equal((await migrateLegacyMemoryStore(engine, { workspaceRoot: project })).migrated, 0);
});

test('the default engine migrates existing SQLite memory during prompt composition', async (t) => {
  const { home, project } = await withHome(t);
  const { loadConfig } = await import('../src/core/config-store.js');
  const { buildMemorySnapshot } = await import('../src/core/memory-prompt.js');
  const configFile = path.join(home, 'global', 'config.json');
  await fs.mkdir(path.dirname(configFile), { recursive: true });
  await fs.writeFile(configFile, JSON.stringify({ memory: { engine: 'legacy', enabled: true } }));
  const legacy = getGlobalDatabase();
  upsertMemory(legacy, normalizePersistentMemory({
    id: 'preferences-from-earlier-sqlite', kind: 'preference', pinned: true,
    content: 'Always state assumptions.',
  }, 'user'));
  const config = await loadConfig();
  const engine = getRuntimeMemoryEngine({ config, workspaceRoot: project });
  engine.store.db.prepare('INSERT INTO mem_meta (key, value) VALUES (?, ?)')
    .run(`auto_migrated:${engine.scopes.project.id}`, 'previous migration');
  const text = await buildMemorySnapshot({ config, workspaceRoot: project });
  assert.match(text, /<core_memory>[\s\S]*Always state assumptions\./);
  assert.equal(fsSync.existsSync(path.join(home, 'global', 'memory', 'memory.sqlite')), true);
  assert.equal(legacy.prepare('SELECT COUNT(*) AS n FROM memories').get().n, 1);
});

test('codemini run / harness prompts get the L0 block through buildMemorySnapshot', async (t) => {
  const { project } = await withHome(t);
  const { buildMemorySnapshot } = await import('../src/core/memory-prompt.js');
  const engine = getRuntimeMemoryEngine({ config: SQLITE, workspaceRoot: project });
  engine.writer.save({ scope: engine.scopes.user, layer: 'L0', content: 'Always state assumptions.' });
  const text = await buildMemorySnapshot({ config: SQLITE, workspaceRoot: project });
  assert.match(text, /<core_memory>[\s\S]*Always state assumptions\./);
  assert.doesNotMatch(await buildMemorySnapshot({ config: { memory: { enabled: false } }, workspaceRoot: project }), /core_memory/);
});

test('session review only sends new messages (plus a little context) to the extractor', async (t) => {
  const { project } = await withHome(t);
  const prompts = [];
  const complete = async ({ messages }) => { prompts.push(messages.at(-1).content); return { text: '{"candidates":[]}' }; };
  const session = { id: 's-inc', projectDir: project };
  const messages = Array.from({ length: 6 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `message number ${i} with some words` }));
  await reviewSessionIntoSqlite({ session, messages: messages.slice(0, 4), config: SQLITE, complete });
  await reviewSessionIntoSqlite({ session, messages, config: SQLITE, complete });
  assert.equal(prompts.length, 2);
  assert.match(prompts[0], /\[0\|user\]/);
  assert.doesNotMatch(prompts[1], /\[0\|user\]|\[1\|assistant\]/);
  assert.match(prompts[1], /\[4\|user\][\s\S]*\[5\|assistant\]/);
  // Nothing new: no extraction call at all.
  const again = await reviewSessionIntoSqlite({ session, messages, config: SQLITE, complete });
  assert.equal(again.queued, false);
  assert.equal(prompts.length, 2);
});

test('memory migrate --dry-run leaves no memory.sqlite behind', async (t) => {
  const { home, project } = await withHome(t);
  const { handleMemory } = await import('../src/commands/memory.js');
  const db = getGlobalDatabase();
  upsertMemory(db, normalizePersistentMemory({ scope: 'global', kind: 'preference', content: 'Prefers concise answers', summary: 'concise answers' }));
  const logs = [];
  const log = console.log;
  console.log = (line) => logs.push(line);
  try {
    await handleMemory(['migrate', '--dry-run', '--project', project]);
  } finally {
    console.log = log;
  }
  assert.equal(JSON.parse(logs.at(-1)).dryRun, true);
  assert.ok(JSON.parse(logs.at(-1)).items >= 1, 'dry run still plans the legacy rows');
  assert.equal(fsSync.existsSync(path.join(home, 'global', 'memory', 'memory.sqlite')), false);
});

test('memory migrate --dry-run reads JSON without writing source or existing target', async (t) => {
  const { home, project } = await withHome(t);
  const { handleMemory } = await import('../src/commands/memory.js');
  const directory = path.join(home, 'global', 'memory');
  const target = path.join(directory, 'memory.sqlite');
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, 'user.json'), JSON.stringify({ items: [
    { id: 'json-memory', kind: 'preference', content: 'Prefer concise summaries.' },
  ] }));
  openMemoryDatabase(target).db.close();
  const before = await fs.readFile(target);
  const logs = [];
  const log = console.log;
  try {
    console.log = (line) => logs.push(line);
    await handleMemory(['migrate', '--dry-run', '--project', project]);
  } finally {
    console.log = log;
  }
  assert.equal(JSON.parse(logs.at(-1)).items, 1);
  assert.deepEqual(await fs.readFile(target), before);
  assert.equal(fsSync.existsSync(path.join(home, 'global', 'codemini.sqlite')), false);
});

test('sqlite engine: forget_memory is a directly visible tool', async (t) => {
  const { project } = await withHome(t);
  const tools = getBuiltinTools({ workspaceRoot: project, config: SQLITE });
  const names = tools.definitions.map((def) => def.function?.name);
  assert.ok(names.includes('forget_memory'));
  assert.ok(!Object.keys(tools.deferredDefinitions || {}).includes('forget_memory'));
});

test('save_memory with replaces updates the fact in place and keeps the old version in history', async (t) => {
  const { project } = await withHome(t);
  const tools = getBuiltinTools({ workspaceRoot: project, config: SQLITE });
  const first = await tools.handlers.save_memory({ content: 'Unit tests run with `pnpm test:unit` in this repo.', scope: 'project', kind: 'domain' });
  const second = await tools.handlers.save_memory({ content: 'Unit tests run with `bun test` in this repo (migrated from pnpm).', replaces: first.fact_id });
  assert.equal(second.fact_id, first.fact_id);
  assert.equal(second.version, 2);
  const read = await tools.handlers.memory_read({ fact_id: first.fact_id, history: true });
  const text = JSON.stringify(read);
  assert.match(text, /bun test/);
  assert.match(text, /pnpm test:unit/, 'old version still in history');
});

test('secrets in a reviewed session never reach the memory DB or the extractor prompt', async (t) => {
  const { project } = await withHome(t);
  const prompts = [];
  const complete = async ({ messages }) => { prompts.push(messages.at(-1).content); return { text: '{"candidates":[]}' }; };
  const token = 'ghp_aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5';
  const value = 'example credential placeholder';
  const messages = [
    { role: 'user', content: `Here is my deploy token ${token}, keep it handy.` },
    { role: 'user', content: `"password": "${value}"` },
    { role: 'assistant', content: 'I will not store it.' }
  ];
  await reviewSessionIntoSqlite({ session: { id: 's-secret', projectDir: project }, messages, config: SQLITE, complete });
  const engine = getRuntimeMemoryEngine({ config: SQLITE, workspaceRoot: project });
  const dump = JSON.stringify(engine.store.db.prepare('SELECT payload_json FROM mem_jobs').all())
    + JSON.stringify(engine.store.db.prepare('SELECT content FROM mem_versions').all());
  assert.ok(!dump.includes(token), 'token persisted in memory.sqlite');
  assert.ok(prompts.length === 1 && !prompts[0].includes(token), 'token sent to the extractor');
  assert.doesNotMatch(dump, /example credential placeholder/);
  assert.doesNotMatch(prompts[0], /example credential placeholder/);
  assert.match(prompts[0], /\[REDACTED\]/);
});

test('use signal: memory_read and fact ids cited in a reply bump hit_count; unknown ids are ignored', async (t) => {
  const { project } = await withHome(t);
  const { recordSqliteMemoryCitations } = await import('../src/core/memory/runtime.js');
  const tools = getBuiltinTools({ workspaceRoot: project, config: SQLITE });
  const a = await tools.handlers.save_memory({ content: 'Prefers ripgrep over grep.', scope: 'user', kind: 'preference' });
  const b = await tools.handlers.save_memory({ content: 'Unit tests run with `bun test`.', scope: 'project', kind: 'domain' });
  await tools.handlers.memory_read({ fact_id: a.fact_id });
  const n = recordSqliteMemoryCitations({ config: SQLITE, workspaceRoot: project,
    text: `Run bun test (${b.fact_id}); see also m_00000000-0000-0000-0000-000000000000.` });
  assert.equal(n, 1);
  const engine = getRuntimeMemoryEngine({ config: SQLITE, workspaceRoot: project });
  const hits = Object.fromEntries(engine.store.db.prepare('SELECT fact_id, hit_count FROM mem_facts').all().map((row) => [row.fact_id, row.hit_count]));
  assert.equal(hits[a.fact_id], 1);
  assert.equal(hits[b.fact_id], 1);
});

test('save_memory to the user scope stores a project-independent statement', async (t) => {
  const { project } = await withHome(t);
  const tools = getBuiltinTools({ workspaceRoot: project, config: SQLITE });
  const saved = await tools.handlers.save_memory({ scope: 'user', kind: 'preference',
    content: "The user personally prefers 4-space indentation in their own code (outside this repo's 2-space convention)." });
  assert.equal(saved.scope, 'user');
  const read = await tools.handlers.memory_read({ fact_id: saved.fact_id });
  assert.equal(read.item.content, 'The user personally prefers 4-space indentation in their own code.');
  const bound = await tools.handlers.save_memory({ scope: 'user', kind: 'preference', content: 'The user wants this repo to use tabs.' });
  assert.equal(bound.scope, 'project');
  assert.equal(bound.pending_scope, true);
});

test('Dream reconciliation runs through the auxiliary model with short refs and a token cap', async (t) => {
  const { project } = await withHome(t);
  const calls = [];
  const complete = async (request) => {
    calls.push(request);
    const system = request.messages[0].content;
    if (/reconcile/i.test(system)) {
      return { text: JSON.stringify({ merges: [{ keep: 'm1', drop: ['m2'], content: 'The user prefers answers that lead with the conclusion.' }], supersedes: [], conflicts: [] }) };
    }
    return { text: '{"candidates":[]}' };
  };
  const engine = getRuntimeMemoryEngine({ config: SQLITE, workspaceRoot: project, complete });
  const a = engine.writer.save({ scope: engine.scopes.user, content: 'The user wants the conclusion first.' });
  const b = engine.writer.save({ scope: engine.scopes.user, content: 'Lead every answer with the conclusion.' });
  await kickMemoryWorker(engine);
  const reconcile = calls.filter((request) => /reconcile/i.test(request.messages[0].content));
  assert.equal(reconcile.length, 1);
  assert.ok(Number(reconcile[0].maxTokens) > 0 && Number(reconcile[0].maxTokens) <= 1024, 'bounded output');
  assert.doesNotMatch(reconcile[0].messages.at(-1).content, /m_[0-9a-f]{8}-/, 'no raw fact ids in the prompt');
  const status = (id) => engine.store.db.prepare('SELECT status FROM mem_facts WHERE fact_id = ?').get(id).status;
  assert.deepEqual([status(a.factId), status(b.factId)].sort(), ['active', 'invalidated']);
  assert.equal(engine.access.search('conclusion', { k: 5 }).length, 1);
});

test('settings and docs expose memory.enabled as the master switch', async () => {
  const settings = await fs.readFile(new URL('../codemini-web/client/src/lib/settings-config.js', import.meta.url), 'utf8');
  assert.match(settings, /path:\s*"memory\.enabled"/);
  assert.match(settings, /tab:\s*"context"/);
  const en = await fs.readFile(new URL('../codemini-web/client/i18n/en.js', import.meta.url), 'utf8');
  const zh = await fs.readFile(new URL('../codemini-web/client/i18n/zh.js', import.meta.url), 'utf8');
  assert.match(en, /memoryEnabled:/);
  assert.match(zh, /memoryEnabled:/);
  const docs = await fs.readFile(new URL('../docs/agents/memory-sqlite.md', import.meta.url), 'utf8');
  assert.match(docs, /memory\.enabled/);
  assert.match(docs, /master switch/);
});

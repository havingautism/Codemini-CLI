import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  admitCandidates,
  classifyScope,
  buildCoreSnapshot,
  createMemoryAccess,
  createMemoryWorker,
  createMemoryWriter,
  createSqliteMemoryEngine,
  listEffectiveSkills,
  loadEffectiveSkill,
  MemoryConflictError,
  MemoryPermissionError,
  openMemoryDatabase,
  planSnapshotRefresh,
  renderMarkdownView,
  syncSkillsFromGit
} from '../src/core/memory/index.js';
import { loadConfig, setConfigValue } from '../src/core/config-store.js';
import { writeTx } from '../src/core/memory/db.js';
import { insertFact } from '../src/core/memory/writer.js';

const OWNER = 'user:bruce';
const USER = { type: 'user', id: 'bruce' };
const PURPOSES = ['retrieval', 'context_injection', 'consolidation', 'cross_session'];

// Inserts a duplicate active fact the way builds before save-time dedupe did.
function seedDuplicate(store, scope, content) {
  return writeTx(store, 'user', ({ tx, at }) => insertFact(store, { tx, at, actor: OWNER, origin: 'user', scope,
    category: 'preference', layer: 'L1', status: 'active', content, summary: '', epistemic: 'fact', confidence: 0.9 }));
}

async function setup(t, { extractor, reviewer } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-memdb-'));
  const file = path.join(dir, 'memory.sqlite');
  const clock = { t: Date.UTC(2026, 0, 1) };
  const now = () => clock.t;
  const store = openMemoryDatabase(file, { now });
  const writer = createMemoryWriter(store, { principal: OWNER });
  const access = createMemoryAccess(store, { principal: OWNER });
  const worker = createMemoryWorker(store, { extractor, reviewer, backoffMs: () => 1000 });
  writer.ensureOwner(USER);
  for (const purpose of PURPOSES) writer.grantPurpose({ scope: USER, purpose });
  const opened = [store];
  t.after(async () => {
    for (const item of opened) { try { item.db.close(); } catch { /* closed */ } }
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const reopen = () => {
    const other = openMemoryDatabase(file, { now });
    opened.push(other);
    return other;
  };
  const tick = (ms = 1000) => { clock.t += ms; return clock.t; };
  return { store, writer, access, worker, clock, tick, reopen, file };
}

const ids = (results) => results.map((item) => item.factId);

test('delete is invisible on the next read even while FTS rows are still stale', async (t) => {
  const { store, writer, access, worker, reopen } = await setup(t);
  const saved = writer.save({ scope: USER, content: '回复默认使用中文，代码标识符保持英文', category: 'preference' });
  await worker.drain();
  assert.deepEqual(ids(await access.search('中文')), [saved.factId]);

  // A second connection (e.g. Web server vs. TUI) reads the same file.
  const other = reopen();
  const otherAccess = createMemoryAccess(other, { principal: OWNER });
  assert.equal((await otherAccess.search('中文')).length, 1);

  writer.remove({ factId: saved.factId, reason: 'user asked' });
  // Derived rows are untouched until the worker runs.
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM mem_fts WHERE mem_fts MATCH '\"中文\"'").get().n, 1);

  assert.deepEqual(await access.search('中文'), []);
  assert.deepEqual(await otherAccess.search('中文'), []);
  assert.equal(access.read(saved.factId), null);
  assert.equal(otherAccess.read(saved.factId), null);
  assert.equal(store.db.isTransaction, false);
  assert.equal(other.db.isTransaction, false);

  await worker.drain();
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM mem_fts WHERE mem_fts MATCH '\"中文\"'").get().n, 0);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM mem_index_state').get().n, 0);
});

test('access layer refuses to read inside an open transaction (no stale snapshot reuse)', async (t) => {
  const { store, writer, access } = await setup(t);
  const saved = writer.save({ scope: USER, content: 'prefer small focused pull requests' });
  store.db.exec('BEGIN');
  try {
    assert.throws(() => access.read(saved.factId), /existing transaction/);
  } finally {
    store.db.exec('ROLLBACK');
  }
  assert.equal(access.read(saved.factId).factId, saved.factId);
});

test('purpose revoke and role revoke apply to the next read; re-grant restores', async (t) => {
  const { writer, access, worker, store } = await setup(t);
  const a = writer.save({ scope: USER, content: 'deploy target is the intranet Kylin server' });
  const b = writer.save({ scope: USER, content: 'deploy uses docker compose on the server' });
  await worker.drain();
  assert.equal((await access.search('deploy server', { k: 5 })).length, 2);

  writer.revokePurpose({ factId: a.factId, purpose: 'retrieval' });
  assert.deepEqual(ids(await access.search('deploy server', { k: 5 })), [b.factId]);
  assert.equal(access.read(a.factId), null);
  // Other purposes for the same fact are unaffected.
  assert.equal(access.read(a.factId, { purpose: 'context_injection' }).factId, a.factId);

  writer.grantPurpose({ factId: a.factId, purpose: 'retrieval' });
  assert.equal((await access.search('deploy server', { k: 5 })).length, 2);

  writer.grantRole({ scope: USER, to: 'agent:reviewer', role: 'reader' });
  const reviewer = createMemoryAccess(store, { principal: 'agent:reviewer' });
  assert.equal((await reviewer.search('deploy', { k: 5 })).length, 2);
  writer.revokeRole({ scope: USER, from: 'agent:reviewer' });
  assert.deepEqual(await reviewer.search('deploy', { k: 5 }), []);
  assert.equal(reviewer.read(b.factId), null);

  // Scope-level revoke wins over any per-item grant: the whole scope goes dark.
  writer.revokePurpose({ scope: USER, purpose: 'retrieval' });
  assert.deepEqual(await access.search('deploy', { k: 5 }), []);
  assert.equal(access.read(a.factId), null);
  writer.grantPurpose({ scope: USER, purpose: 'retrieval' });
  assert.equal((await access.search('deploy', { k: 5 })).length, 2);
});

test('bitemporal reads: valid time vs transaction time, changes vs corrections', async (t) => {
  const { writer, access, tick } = await setup(t);
  const t0 = tick();
  const saved = writer.save({ scope: USER, category: 'decision', content: 'package manager is npm' });
  const t1 = tick();
  const changed = writer.update({ factId: saved.factId, expectedRevision: saved.revision, content: 'package manager is pnpm' });
  const t2 = tick();
  writer.update({ factId: saved.factId, expectedRevision: changed.revision, content: 'package manager is pnpm 9', mode: 'correction' });
  tick();

  assert.equal(access.read(saved.factId).content, 'package manager is pnpm 9');
  // What the system believed at each transaction time.
  assert.equal(access.read(saved.factId, { asOfMs: t0 }).content, 'package manager is npm');
  assert.equal(access.read(saved.factId, { asOfMs: t1 }).content, 'package manager is pnpm');
  // What is (now) recorded as true at an earlier valid time: the change kept history.
  assert.equal(access.read(saved.factId, { validAtMs: t0 }).content, 'package manager is npm');
  // The correction replaced the pnpm claim for its whole valid period.
  assert.equal(access.read(saved.factId, { validAtMs: t2 }).content, 'package manager is pnpm 9');
  assert.equal(access.read(saved.factId, { asOfMs: t0 - 10_000 }), null);
  assert.ok(access.history(saved.factId).length >= 4);

  // Deletion is judged on the latest state, even for historical reads.
  writer.remove({ factId: saved.factId });
  assert.equal(access.read(saved.factId, { asOfMs: t0 }), null);
  assert.deepEqual(access.history(saved.factId), []);
});

test('authorization is applied before Top-K: no leakage and k results when enough are visible', async (t) => {
  const { writer, worker, store } = await setup(t);
  const secret = { type: 'project', id: 'secret-repo' };
  const shared = { type: 'project', id: 'shared-repo' };
  for (const scope of [secret, shared]) {
    writer.ensureOwner(scope);
    for (const purpose of PURPOSES) writer.grantPurpose({ scope, purpose });
  }
  for (let i = 0; i < 12; i += 1) {
    writer.save({ scope: secret, category: 'domain', content: `redis cache redis cache redis cache eviction policy note ${i}` });
  }
  const visible = [];
  for (let i = 0; i < 4; i += 1) {
    visible.push(writer.save({ scope: shared, category: 'domain', content: `redis notes for shared service ${i}` }).factId);
  }
  writer.grantRole({ scope: shared, to: 'agent:x', role: 'reader' });
  await worker.drain();

  // Without auth the top 3 BM25 hits all belong to the secret scope.
  const naive = store.db.prepare(`SELECT f.scope_id FROM mem_fts JOIN mem_versions v ON v.vid = mem_fts.rowid
    JOIN mem_facts f ON f.fact_id = v.fact_id WHERE mem_fts MATCH '"redis" OR "cache"' ORDER BY bm25(mem_fts) LIMIT 3`).all();
  assert.deepEqual(naive.map((row) => row.scope_id), ['secret-repo', 'secret-repo', 'secret-repo']);

  const agent = createMemoryAccess(store, { principal: 'agent:x' });
  const results = await agent.search('redis cache', { k: 3 });
  assert.equal(results.length, 3);
  assert.ok(results.every((item) => item.scope.id === 'shared-repo'));
  assert.ok(results.every((item) => visible.includes(item.factId)));
  assert.ok(results.every((item) => item.source && Array.isArray(item.evidence) && item.purpose === 'retrieval'));
});

test('scope isolation for writes and reads', async (t) => {
  const { writer, store, worker } = await setup(t);
  const projectA = { type: 'project', id: 'a' };
  const projectB = { type: 'project', id: 'b' };
  const alice = createMemoryWriter(store, { principal: 'user:alice' });
  writer.ensureOwner(projectA);
  alice.ensureOwner(projectB);
  writer.grantPurpose({ scope: projectA, purpose: 'retrieval' });
  alice.grantPurpose({ scope: projectB, purpose: 'retrieval' });
  writer.save({ scope: projectA, category: 'domain', content: 'build with vite in project a' });
  alice.save({ scope: projectB, category: 'domain', content: 'build with webpack in project b' });
  assert.throws(() => writer.save({ scope: projectB, content: 'sneaky write into b' }), MemoryPermissionError);
  await worker.drain();
  const bruce = createMemoryAccess(store, { principal: OWNER });
  const hits = await bruce.search('build', { k: 10, scopes: [] });
  assert.deepEqual(hits.map((item) => item.scope.id), ['a']);
});

test('optimistic locking and idempotent user writes', async (t) => {
  const { writer, store } = await setup(t);
  const first = writer.save({ idempotencyKey: 'k1', scope: USER, content: 'prefers dark theme in the web ui' });
  const replay = writer.save({ idempotencyKey: 'k1', scope: USER, content: 'prefers dark theme in the web ui' });
  assert.equal(replay.factId, first.factId);
  assert.equal(replay.replayed, true);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM mem_facts').get().n, 1);
  writer.update({ factId: first.factId, expectedRevision: 1, content: 'prefers dark theme everywhere' });
  assert.throws(
    () => writer.update({ factId: first.factId, expectedRevision: 1, content: 'stale edit' }),
    MemoryConflictError
  );
  assert.throws(() => writer.save({ scope: USER, content: 'my github_token = ghp_abcdefghijklmnopqrstuvwxyz' }), /sensitive/);
});

test('worker: idempotent jobs, retry with backoff, dead letter, lease recovery', async (t) => {
  let failures = 2;
  const extractor = async (payload) => {
    if (failures-- > 0) throw new Error('gateway 503');
    return payload.records.map((record) => ({ category: 'preference', content: record.text, epistemic: 'fact',
      evidence: [{ kind: 'user_message', ref: `${payload.sessionId}:${record.id}` }] }));
  };
  const { writer, worker, store, tick } = await setup(t, { extractor });
  const records = [{ id: 1, text: 'run tests with npm test before committing' }];
  worker.enqueueExtraction({ sessionId: 's1', scopes: { user: USER }, records });
  worker.enqueueExtraction({ sessionId: 's1', scopes: { user: USER }, records });
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM mem_jobs WHERE kind = 'extract'").get().n, 1);

  let result = await worker.runOnce();
  assert.equal(result.ok, false);
  assert.equal(await worker.runOnce(), null); // backoff: not due yet
  tick(1500);
  result = await worker.runOnce();
  assert.equal(result.ok, false);
  tick(1500);
  await worker.drain();
  const job = store.db.prepare("SELECT status, attempts FROM mem_jobs WHERE kind = 'extract'").get();
  assert.deepEqual({ ...job }, { status: 'done', attempts: 3 });
  const written = store.db.prepare("SELECT COUNT(*) AS n FROM mem_facts WHERE origin = 'worker'").get().n;
  assert.equal(written, 1);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM mem_index_state').get().n, 1);

  // Re-running is a no-op.
  await worker.drain();
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM mem_facts WHERE origin = 'worker'").get().n, written);

  // Dead letter after max attempts.
  const broken = createMemoryWorker(store, { extractor: async () => { throw new Error('down'); }, backoffMs: () => 0 });
  broken.enqueueExtraction({ sessionId: 's2', scopes: { user: USER }, records: [{ id: 2, text: 'another durable preference about logs' }] });
  for (let i = 0; i < 10; i += 1) await broken.runOnce();
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM mem_jobs WHERE status = 'dead'").get().n, 1);

  // A crashed worker's lease expires and the job is reclaimed.
  writer.save({ scope: USER, content: 'lease recovery check entry' });
  worker.pump();
  store.db.prepare("UPDATE mem_jobs SET status = 'running', lease_until_ms = 0 WHERE status = 'pending' AND kind = 'index'").run();
  await worker.drain();
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM mem_jobs WHERE status IN ('running','pending')").get().n, 0);
});

test('dreaming does not feed back into itself', async (t) => {
  const { writer, worker, store } = await setup(t);
  writer.save({ scope: USER, content: 'always answer in Chinese' });
  // Re-saving identical content is idempotent now; duplicates left by older
  // builds are seeded directly so consolidation still has something to merge.
  for (let i = 0; i < 2; i += 1) seedDuplicate(store, USER, 'always answer in Chinese');
  await worker.drain();
  const dreamJobs = store.db.prepare("SELECT COUNT(*) AS n FROM mem_jobs WHERE kind IN ('consolidate','promote_demote','reflect')").get().n;
  assert.ok(dreamJobs <= 6, `bounded dreaming jobs, got ${dreamJobs}`);
  const workerEvents = store.db.prepare("SELECT COUNT(*) AS n FROM mem_events WHERE origin = 'worker'").get().n;
  assert.ok(workerEvents > 0, 'dreaming produced events');
  // Draining again with no new user writes schedules nothing.
  assert.deepEqual(worker.pump(), { events: 0, jobs: 0 });
  assert.deepEqual(await worker.drain(), []);
});

test('consolidation merges duplicates and promotion moves confirmed preferences into L0', async (t) => {
  const { writer, worker, access, store } = await setup(t);
  const first = writer.save({ scope: USER, content: 'always answer in Chinese' });
  // Legacy duplicates (pre-dedupe builds): seeded directly, bypassing writer.save.
  seedDuplicate(store, USER, 'Always answer in  Chinese');
  seedDuplicate(store, USER, 'always answer in chinese');
  await worker.drain();
  const core = access.listCore();
  assert.deepEqual(ids(core), [first.factId]);
  assert.equal((await access.search('chinese', { k: 5 })).length, 1);
});

test('no regeneration after delete, including revocation during an in-flight extraction', async (t) => {
  let release;
  let gate = Promise.resolve();
  const extractor = async (payload) => {
    await gate;
    return payload.records.map((record) => ({
      category: 'preference', content: record.text, epistemic: 'fact', confidence: 0.9,
      evidence: [{ kind: 'user_message', ref: `${payload.sessionId}:${record.id}`, quote: record.text }]
    }));
  };
  const { writer, worker, access, store } = await setup(t, { extractor });
  const records = [{ id: 1, role: 'user', text: '以后提交信息都用英文写' }];
  worker.enqueueExtraction({ sessionId: 's1', scopes: { user: USER }, records });
  await worker.drain();
  const [created] = await access.search('提交信息', { k: 5 });
  assert.ok(created);
  writer.remove({ factId: created.factId });

  worker.enqueueExtraction({ sessionId: 's2', scopes: { user: USER }, records });
  const results = await worker.drain();
  const extract = results.find((item) => item.job === 'extract');
  assert.deepEqual(extract.result.written, []);
  assert.ok(extract.result.dropped.includes('tombstoned'));
  assert.deepEqual(await access.search('提交信息', { k: 5 }), []);

  // Revoke cross-session use while the extractor is still running.
  gate = new Promise((resolve) => { release = resolve; });
  worker.enqueueExtraction({ sessionId: 's3', scopes: { user: USER }, records: [{ id: 2, role: 'user', text: '默认用 pnpm 安装依赖' }] });
  worker.pump();
  const running = worker.runOnce();
  await new Promise((resolve) => setImmediate(resolve));
  writer.revokePurpose({ scope: USER, purpose: 'cross_session' });
  release();
  const outcome = await running;
  assert.equal(outcome.result.skipped, 'not_authorized');
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM mem_facts WHERE origin = 'worker'").get().n, 1);
});

test('deleting a source invalidates derived memories', async (t) => {
  const extractor = async (payload) => [{
    category: 'experience', content: 'Kylin 4.19 kernels need bubblewrap for the sandbox', epistemic: 'fact', confidence: 0.9,
    evidence: [{ kind: 'tool_result', ref: 'raw', factId: payload.records[0].factId }, { kind: 'tool_result', ref: 'raw2' }]
  }];
  const { writer, worker, access } = await setup(t, { extractor });
  const raw = writer.save({ scope: USER, category: 'raw', content: 'uname -r → 4.19.90; landlock unavailable; bwrap ok' });
  worker.enqueueExtraction({ sessionId: 's1', scopes: { user: USER }, records: [{ factId: raw.factId }] });
  await worker.drain();
  const [derived] = await access.search('bubblewrap', { k: 5 });
  assert.ok(derived, 'derived memory exists');
  assert.equal(derived.status, 'active', 'reflection verified a grounded candidate with two evidence refs');
  assert.equal((await access.sessionSearch('landlock', { k: 5 })).length, 1);

  writer.remove({ factId: raw.factId });
  assert.deepEqual(await access.search('bubblewrap', { k: 5 }), []);
  assert.equal(access.read(derived.factId), null);
  assert.deepEqual(await access.sessionSearch('landlock', { k: 5 }), []);
});

test('Chinese and English full-text search', async (t) => {
  const { writer, worker, access } = await setup(t);
  const zh = writer.save({ scope: USER, content: '用户偏好使用中文回复，代码注释用英文' });
  const en = writer.save({ scope: USER, content: 'Use pnpm for workspace installs' });
  await worker.drain();
  for (const query of ['中文', '中文回复', '回复语言', '注释', '中']) {
    assert.ok(ids(await access.search(query, { k: 5 })).includes(zh.factId), query);
  }
  assert.deepEqual(ids(await access.search('pnpm', { k: 5 })), [en.factId]);
  assert.deepEqual(ids(await access.search('Workspace', { k: 5 })), [en.factId]);
});

test('frozen L0 snapshot: stable text, corrections for edits, rebuild for deletes', async (t) => {
  const { writer, access } = await setup(t);
  const a = writer.save({ scope: USER, layer: 'L0', content: 'Bruce prefers concise answers' });
  writer.save({ scope: USER, layer: 'L0', content: 'Timezone is Asia/Shanghai' });
  const frozen = buildCoreSnapshot(access);
  assert.match(frozen.text, /concise/);
  assert.equal(buildCoreSnapshot(access).text, frozen.text, 'byte-identical when nothing changed');
  assert.equal(planSnapshotRefresh(access, frozen).action, 'keep');

  writer.update({ factId: a.factId, expectedRevision: a.revision, content: 'Bruce prefers concise answers with evidence' });
  const plan = planSnapshotRefresh(access, frozen);
  assert.equal(plan.action, 'correct');
  assert.match(plan.corrections, /with evidence/);

  writer.remove({ factId: a.factId });
  assert.equal(planSnapshotRefresh(access, frozen).action, 'rebuild');
  assert.doesNotMatch(buildCoreSnapshot(access).text, /concise/);
});

test('admission gate: value, evidence, facts vs inferences, sensitive content', () => {
  const PROJECT = { type: 'project', id: 'p' };
  const { admitted, rejected } = admitCandidates([
    { category: 'preference', content: '用 pnpm 而不是 npm', epistemic: 'fact', evidence: [{ kind: 'user_message', ref: 's:1' }] },
    { category: 'domain', content: 'The service probably targets Node 22', epistemic: 'fact', evidence: [{ kind: 'assistant', ref: 's:2' }], confidence: 0.95 },
    { category: 'preference', content: '好的', evidence: [{ kind: 'user_message', ref: 's:3' }] },
    { category: 'preference', content: 'password is hunter2 for staging', evidence: [{ kind: 'user_message', ref: 's:4' }] },
    { category: 'decision', content: 'ship the beta on friday', evidence: [] },
    { category: 'gossip', content: 'something else entirely', evidence: [{ ref: 'x' }] }
  ], { scopes: { user: USER, project: PROJECT } });
  assert.equal(admitted.length, 2);
  assert.equal(admitted[0].status, 'active');
  assert.equal(admitted[1].epistemic, 'inference');
  assert.equal(admitted[1].status, 'candidate');
  assert.ok(admitted[1].confidence <= 0.6);
  assert.deepEqual(rejected.map((item) => item.reason), ['low_value', 'sensitive', 'no_evidence', 'category']);
});

test('admission classifies scope: repo/file/architecture -> project, personal -> user, mixed -> pending', () => {
  const cases = [
    ['src/core/chat-runtime.js owns the turn loop', 'project', false],
    ['这个项目的构建用 vite，测试在 tests 目录', 'project', false],
    ['The repo uses a monorepo layout with a shared schema module', 'project', false],
    ['我喜欢简洁的回答，先给结论', 'user', false],
    ['I prefer answers in Chinese', 'user', false],
    ['Coffee breaks at 3pm help focus', 'user', false],
    ['I prefer that this repo keeps tests next to src/ files', 'project', true]
  ];
  for (const [content, scope, pending] of cases) {
    const got = classifyScope({ content });
    assert.equal(got.scope, scope, content);
    assert.equal(got.pending, pending, content);
  }
  assert.deepEqual(classifyScope({ content: 'keep answers short', scopeHint: 'project' }), { scope: 'project', pending: true, reason: 'hint_only' });
  assert.equal(classifyScope({ content: '我喜欢简洁的回答', scopeHint: 'project' }).pending, true);
});

test('markdown view is derived through the access layer', async (t) => {
  const { writer, access } = await setup(t);
  const kept = writer.save({ scope: USER, content: 'keeps this one' });
  const gone = writer.save({ scope: USER, content: 'removes this one' });
  writer.remove({ factId: gone.factId });
  const view = renderMarkdownView(access);
  assert.match(view, new RegExp(kept.factId));
  assert.doesNotMatch(view, /removes this one/);
});

test('skills: git holds versions, SQLite decides the effective one', async (t) => {
  const { store } = await setup(t);
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-skills-'));
  t.after(() => fs.rm(repo, { recursive: true, force: true }));
  const run = (...args) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
  run('init', '-q');
  run('config', 'user.email', 'grok-bot@users.noreply.local');
  run('config', 'user.name', 'Grok Bot');
  await fs.mkdir(path.join(repo, 'skills', 'release-check'), { recursive: true });
  const file = path.join(repo, 'skills', 'release-check', 'SKILL.md');
  await fs.writeFile(file, '---\nname: release-check\ndescription: v1 checklist\n---\nstep one\n');
  run('add', '.');
  run('commit', '-qm', 'v1');
  assert.deepEqual(syncSkillsFromGit(store, { repoDir: repo }).added, ['release-check']);
  assert.equal(listEffectiveSkills(store)[0].description, 'v1 checklist');

  await fs.writeFile(file, '---\nname: release-check\ndescription: v2 checklist\n---\nstep two\n');
  run('commit', '-qam', 'v2');
  assert.match(loadEffectiveSkill(store, { repoDir: repo, name: 'release-check' }).body, /step one/);
  assert.deepEqual(syncSkillsFromGit(store, { repoDir: repo }).updated, ['release-check']);
  assert.match(loadEffectiveSkill(store, { repoDir: repo, name: 'release-check' }).body, /step two/);
});

test('obsolete memory engine selection is omitted on load and removed on save', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-memengine-'));
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  process.env.CODEMINI_GLOBAL_DIR = dir;
  try {
    const configFile = path.join(dir, 'config.json');
    assert.equal(Object.hasOwn((await loadConfig()).memory, 'engine'), false);
    await fs.writeFile(configFile, JSON.stringify({ memory: { engine: 'legacy', enabled: true } }));
    assert.equal(Object.hasOwn((await loadConfig()).memory, 'engine'), false);
    await setConfigValue('memory.enabled', false);
    const saved = JSON.parse(await fs.readFile(configFile, 'utf8'));
    assert.equal(Object.hasOwn(saved.memory, 'engine'), false);
    assert.equal(saved.memory.enabled, false);
  } finally {
    if (previous === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous;
  }
  const engine = createSqliteMemoryEngine({ filePath: path.join(dir, 'm.sqlite'), principal: OWNER });
  assert.ok(engine.access && engine.writer && engine.worker);
  engine.close();
  await fs.rm(dir, { recursive: true, force: true });
});

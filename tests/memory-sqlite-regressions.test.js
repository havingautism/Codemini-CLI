import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createMemoryAccess, createMemoryWorker, createMemoryWriter, openMemoryDatabase } from '../src/core/memory/index.js';

const OWNER = 'user:bruce';
const USER = { type: 'user', id: 'bruce' };
const PROJECT = { type: 'project', id: 'repo' };
const PURPOSES = ['retrieval', 'context_injection', 'consolidation', 'cross_session'];

async function setup(t, { extractor, reconciler } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-memreg-'));
  const store = openMemoryDatabase(path.join(dir, 'memory.sqlite'));
  t.after(async () => { store.db.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const writer = createMemoryWriter(store, { principal: OWNER });
  for (const scope of [USER, PROJECT]) {
    writer.ensureOwner(scope);
    for (const purpose of PURPOSES) writer.grantPurpose({ scope, purpose });
  }
  const access = createMemoryAccess(store, { principal: OWNER, defaultScopes: [PROJECT, USER] });
  const worker = createMemoryWorker(store, { principal: OWNER, extractor, reconciler, backoffMs: () => 0 });
  return { store, writer, access, worker };
}

const workerFacts = (store) => store.db.prepare(`SELECT f.fact_id, f.scope_type, f.status, f.confirm_count, v.content
  FROM mem_facts f JOIN mem_versions v ON v.fact_id = f.fact_id AND v.tx_to IS NULL
  WHERE f.origin = 'worker' AND f.status IN ('active','candidate')`).all();

test('extraction neither sees nor updates a fact denied for consolidation', async (t) => {
  let known;
  let target;
  const { writer, access, worker } = await setup(t, { extractor: async (payload) => {
    known = payload.known;
    return [{ category: 'decision', content: 'Run the juniper protocol weekly.', updates: target.factId,
      epistemic: 'fact', evidence: [{ kind: 'user_message', ref: 'denied#0' }] }];
  } });
  target = writer.save({ scope: PROJECT, content: 'Run the juniper protocol daily.' });
  await worker.drain();
  writer.revokePurpose({ factId: target.factId, purpose: 'consolidation' });
  worker.enqueueExtraction({ sessionId: 'denied', scopes: { project: PROJECT },
    records: [{ index: 0, role: 'user', text: 'juniper protocol' }] });
  await worker.drain();
  assert.deepEqual(known, []);
  assert.equal(access.read(target.factId).content, 'Run the juniper protocol daily.');
});

test('an expired worker cannot requeue an extraction being run by its replacement', async (t) => {
  const { store } = await setup(t);
  let now = 1000;
  store.now = () => now;
  let rejectOld, resolveNew, startOld, startNew;
  const oldStarted = new Promise((resolve) => { startOld = resolve; });
  const newStarted = new Promise((resolve) => { startNew = resolve; });
  const oldWorker = createMemoryWorker(store, { principal: OWNER, leaseMs: 5, extractor: () => new Promise((resolve, reject) => {
    rejectOld = reject;
    startOld();
  }) });
  const newWorker = createMemoryWorker(store, { principal: OWNER, leaseMs: 5, extractor: () => new Promise((resolve) => {
    resolveNew = resolve;
    startNew();
  }) });
  oldWorker.enqueueExtraction({ sessionId: 'lease', scopes: { user: USER }, records: [{ role: 'user', text: 'lease test' }] });
  const oldRun = oldWorker.runOnce();
  await oldStarted;
  now += 6;
  const newRun = newWorker.runOnce();
  await newStarted;
  rejectOld(new Error('old completion failed'));
  await oldRun;
  resolveNew([]);
  await newRun;
  assert.equal(store.db.prepare("SELECT status FROM mem_jobs WHERE kind = 'extract'").get().status, 'done');
});

test('extraction redacts credentials from both new and previously queued records', async (t) => {
  const seen = [];
  const { store, worker } = await setup(t, { extractor: async ({ records }) => {
    seen.push(records[0].text);
    return [];
  } });
  const original = 'APP_PASSWORD = \x60synthetic queue placeholder\x60';
  worker.enqueueExtraction({ sessionId: 'current', scopes: { project: PROJECT }, records: [{ role: 'user', text: original }] });
  worker.enqueueExtraction({ sessionId: 'previous', scopes: { project: PROJECT }, records: [{ role: 'user', text: 'placeholder' }] });
  const jobs = store.db.prepare("SELECT job_id, payload_json FROM mem_jobs WHERE kind = 'extract' ORDER BY job_id").all();
  assert.doesNotMatch(jobs[0].payload_json, /synthetic queue placeholder/);
  const previous = JSON.parse(jobs[1].payload_json);
  previous.records[0].text = original;
  store.db.prepare('UPDATE mem_jobs SET payload_json = ? WHERE job_id = ?').run(JSON.stringify(previous), jobs[1].job_id);
  await worker.drain();
  assert.deepEqual(seen, ['APP_PASSWORD = [REDACTED]', 'APP_PASSWORD = [REDACTED]']);
});

test('a deleted memory is not regenerated in the other scope or under a paraphrase with the same key', async (t) => {
  let next = [];
  const { store, writer, worker } = await setup(t, { extractor: async () => next });
  const deleted = writer.save({ scope: USER, content: 'keep answers short', semanticKey: 'answer-length' });
  writer.remove({ factId: deleted.factId });

  // Same text, but the extractor now hints "project": admission would place it there.
  next = [{ category: 'preference', content: 'keep answers short', scopeHint: 'project', epistemic: 'fact',
    evidence: [{ kind: 'user_message', ref: 's1#0' }] }];
  worker.enqueueExtraction({ sessionId: 's1', scopes: { user: USER, project: PROJECT }, records: [{ index: 0 }] });
  await worker.drain();
  // Paraphrase carrying the deleted fact's semantic key.
  next = [{ category: 'preference', content: 'Answers should be brief.', semanticKey: 'answer-length', epistemic: 'fact',
    evidence: [{ kind: 'user_message', ref: 's2#0' }] }];
  worker.enqueueExtraction({ sessionId: 's2', scopes: { user: USER, project: PROJECT }, records: [{ index: 1 }] });
  await worker.drain();
  assert.deepEqual(workerFacts(store), []);
});


test('legacy migration does not resurrect content deleted in another scope', async (t) => {
  const { migrateLegacyMemories } = await import('../src/core/memory/migrate-legacy.js');
  const { store, writer } = await setup(t);
  const gone = writer.save({ scope: USER, content: 'Staging host is old-box-01' });
  writer.remove({ factId: gone.factId });
  const engine = { store, scopes: { user: USER, project: PROJECT } };
  const report = migrateLegacyMemories(engine, [{ source: 'legacy-project:repo', rows: [{
    id: 'p1', scope: 'project', kind: 'note', content: 'Staging host is old-box-01', summary: '', lifecycle: 'operational',
    confidence: 0.8, pinned: 0, created_at: '2026-01-01T00:00:00.000Z'
  }] }]);
  assert.equal(report.migrated, 0);
  assert.equal(report.skipped.tombstoned, 1);
});

test('re-extracting the same evidence does not count as a new confirmation', async (t) => {
  const candidate = { category: 'preference', content: 'reply in Chinese by default', epistemic: 'fact', confidence: 0.9,
    evidence: [{ kind: 'user_message', ref: 'sess#0' }] };
  let evidence = candidate.evidence;
  const { store, worker } = await setup(t, { extractor: async () => [{ ...candidate, evidence }] });
  for (let i = 0; i < 3; i += 1) {
    // A growing session is reviewed again; the old message is cited again.
    worker.enqueueExtraction({ sessionId: 'sess', scopes: { user: USER, project: PROJECT }, records: [{ index: 0 }, { index: i + 1 }] });
    await worker.drain();
  }
  let [fact] = workerFacts(store);
  assert.equal(fact.confirm_count, 0, 'same evidence, no confirmation');
  assert.equal(store.db.prepare("SELECT layer FROM mem_facts WHERE fact_id = ?").get(fact.fact_id).layer, 'L1', 'not promoted by repetition');

  // Independent evidence from another session does confirm.
  evidence = [{ kind: 'user_message', ref: 'other#3' }];
  worker.enqueueExtraction({ sessionId: 'other', scopes: { user: USER, project: PROJECT }, records: [{ index: 3 }] });
  await worker.drain();
  [fact] = workerFacts(store);
  assert.equal(fact.confirm_count, 1);
});

test('project wins even when the project entry ranks outside the Top-K pool', async (t) => {
  const { writer, access, worker } = await setup(t);
  writer.save({ scope: PROJECT, semanticKey: 'indent', content: 'two spaces for this repository (indent)' });
  for (let i = 0; i < 8; i += 1) writer.save({ scope: PROJECT, content: `indent indent rule number ${i}` });
  const shadowed = writer.save({ scope: USER, semanticKey: 'indent', content: 'indent indent indent with tabs, indent always' });
  await worker.drain();
  for (const k of [1, 3, 5]) {
    const hits = access.search('indent', { k });
    assert.equal(hits.length, k);
    assert.ok(!hits.some((item) => item.factId === shadowed.factId), `k=${k}: shadowed user entry leaked`);
  }
  // Without a project scope in view the personal entry is visible again.
  assert.ok(access.search('indent', { k: 3, scopes: [USER] }).some((item) => item.factId === shadowed.factId));
});

test('a decayed L0 fact stays demoted until it is confirmed again', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-memdecay-'));
  let clock = Date.UTC(2026, 0, 1);
  const store = openMemoryDatabase(path.join(dir, 'memory.sqlite'), { now: () => clock });
  t.after(async () => { store.db.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const writer = createMemoryWriter(store, { principal: OWNER });
  writer.ensureOwner(USER);
  for (const purpose of PURPOSES) writer.grantPurpose({ scope: USER, purpose });
  let next = [];
  const worker = createMemoryWorker(store, { principal: OWNER, extractor: async () => next, backoffMs: () => 0 });
  const layer = (id) => store.db.prepare('SELECT layer FROM mem_facts WHERE fact_id = ?').get(id).layer;

  const fact = writer.save({ scope: USER, category: 'preference', content: 'answers in Chinese', confidence: 0.9 });
  store.db.prepare('UPDATE mem_facts SET confirm_count = 3 WHERE fact_id = ?').run(fact.factId);
  writer.save({ scope: USER, content: 'nudge one' });
  await worker.drain();
  assert.equal(layer(fact.factId), 'L0');

  clock += 400 * 86_400_000; // 0.9 * 0.5^(400/90) ≈ 0.04, below the demotion threshold
  writer.save({ scope: USER, content: 'nudge two' });
  await worker.drain();
  assert.equal(layer(fact.factId), 'L1', 'decayed fact was demoted and immediately re-promoted');

  writer.save({ scope: USER, content: 'nudge three' });
  await worker.drain();
  assert.equal(layer(fact.factId), 'L1');

  // New, independent evidence refreshes it.
  next = [{ category: 'preference', content: 'answers in Chinese', epistemic: 'fact', confidence: 0.9,
    evidence: [{ kind: 'user_message', ref: 's9#0' }] }];
  worker.enqueueExtraction({ sessionId: 's9', scopes: { user: USER }, records: [{ index: 0, role: 'user', text: 'answer in Chinese please' }] });
  await worker.drain();
  writer.save({ scope: USER, content: 'nudge four' });
  await worker.drain();
  assert.equal(layer(fact.factId), 'L0');
});

test('extraction sees related stored memories: a restatement confirms, a change supersedes with history', async (t) => {
  let seen = [];
  let next = () => [];
  const { store, writer, access, worker } = await setup(t, { extractor: async (payload) => { seen = payload.known || []; return next(payload.known || []); } });
  const tests = writer.save({ scope: PROJECT, category: 'domain', content: 'In repo-alpha unit tests run with `pnpm test:unit`.' });
  await worker.drain();
  const ref = (n) => [{ kind: 'user_message', ref: `s${n}#0` }];

  // Paraphrase of a stored fact, linked by the extractor.
  next = (known) => [{ category: 'domain', content: 'repo-alpha runs its unit tests via `pnpm test:unit`.', epistemic: 'fact',
    confidence: 0.9, scopeHint: 'project', sameAs: known[0]?.id, evidence: ref(1) }];
  worker.enqueueExtraction({ sessionId: 's1', scopes: { project: PROJECT, user: USER }, records: [{ index: 0, role: 'user', text: 'we run unit tests with pnpm test:unit in repo-alpha' }] });
  await worker.drain();
  assert.ok(seen.some((item) => item.id === tests.factId), 'extractor was shown the stored fact');
  const facts = () => store.db.prepare("SELECT fact_id, confirm_count, current_version FROM mem_facts WHERE layer <> 'L2' AND status = 'active'").all();
  assert.equal(facts().length, 1, 'no paraphrase duplicate');
  assert.equal(facts()[0].confirm_count, 1);

  // A change: new version of the same fact, old one kept in history.
  next = (known) => [{ category: 'domain', content: 'repo-alpha migrated to bun; unit tests run with `bun test`.', epistemic: 'fact',
    confidence: 0.9, scopeHint: 'project', updates: known[0]?.id, evidence: ref(2) }];
  worker.enqueueExtraction({ sessionId: 's2', scopes: { project: PROJECT, user: USER }, records: [{ index: 0, role: 'user', text: 'we migrated repo-alpha unit tests from pnpm to bun test' }] });
  await worker.drain();
  assert.equal(facts().length, 1);
  assert.equal(facts()[0].current_version, 2);
  assert.match(access.read(tests.factId).content, /bun test/);
  assert.ok(access.history(tests.factId).some((version) => /pnpm/.test(version.content)), 'old version kept');
  assert.ok(!access.search('pnpm', { k: 5 }).some((item) => /pnpm test:unit`\.$/.test(item.content) && item.factId !== tests.factId));

  // After a worker-side revision the closed-out copy of the old version still
  // has tx_to NULL (it is the record of what was valid until now). Worker
  // reads must use the version valid now, or the extractor is shown stale
  // text and a second change supersedes the wrong row.
  next = (known) => [{ category: 'domain', content: 'repo-alpha unit tests now run with `bun test --coverage`.', epistemic: 'fact',
    confidence: 0.9, scopeHint: 'project', updates: known[0]?.id, evidence: ref(3) }];
  worker.enqueueExtraction({ sessionId: 's3', scopes: { project: PROJECT, user: USER }, records: [{ index: 0, role: 'user', text: 'repo-alpha unit tests: bun test with coverage now' }] });
  await worker.drain();
  const shown = seen.filter((item) => item.id === tests.factId);
  assert.equal(shown.length, 1, 'one entry per fact');
  assert.match(shown[0].content, /bun test/, 'the current version, not the closed-out pnpm one');
  assert.equal(facts()[0].current_version, 3);
  assert.match(access.read(tests.factId).content, /--coverage/);
  const open = store.db.prepare('SELECT version, content FROM mem_versions WHERE fact_id = ? AND tx_to IS NULL AND valid_to_ms IS NULL').all(tests.factId);
  assert.equal(open.length, 1, 'exactly one version is current and valid now');
});

test('a confirmation alone wakes promotion: a twice-stated preference reaches L0 without any other write', async (t) => {
  let next = [];
  const { store, writer, worker } = await setup(t, { extractor: async () => next });
  const pref = writer.save({ scope: USER, category: 'preference', content: 'The user prefers 4-space indentation in personal code.', confidence: 0.9 });
  store.db.prepare('UPDATE mem_facts SET confirm_count = 1 WHERE fact_id = ?').run(pref.factId);
  await worker.drain();
  const layer = () => store.db.prepare('SELECT layer, confirm_count FROM mem_facts WHERE fact_id = ?').get(pref.factId);
  assert.equal(layer().layer, 'L1');
  next = [{ category: 'preference', content: 'The user prefers 4-space indentation in personal code.', epistemic: 'fact', confidence: 0.9,
    scopeHint: 'user', evidence: [{ kind: 'user_message', ref: 's7#0' }] }];
  worker.enqueueExtraction({ sessionId: 's7', scopes: { user: USER }, records: [{ index: 0, role: 'user', text: 'reminder: 4-space indentation in my own code' }] });
  await worker.drain();
  assert.equal(layer().confirm_count, 2);
  assert.equal(layer().layer, 'L0');
});

test('category-level questions find facts by kind and scope ("my personal preferences")', async (t) => {
  const { writer, access, worker } = await setup(t);
  const pref = writer.save({ scope: USER, category: 'preference', content: 'Uses 4-space indentation in own code.' });
  const decision = writer.save({ scope: PROJECT, category: 'decision', content: 'Adopted bun as the test runner.' });
  await worker.drain();
  assert.ok(access.search('personal coding preferences', { k: 5 }).some((hit) => hit.factId === pref.factId));
  assert.ok(access.search('what did we decide for this project', { k: 5 }).some((hit) => hit.factId === decision.factId));
});

test('admission: no facts about the assistant or the memory system; experience needs an observed tool result', async () => {
  const { admitCandidates } = await import('../src/core/memory/admission.js');
  const scopes = { user: USER, project: PROJECT };
  const user = [{ kind: 'user_message', ref: 's#0' }];
  const { admitted, rejected } = admitCandidates([
    { category: 'experience', content: 'The assistant has no tool to delete saved memory entries.', epistemic: 'fact', confidence: 0.9, evidence: user },
    { category: 'experience', content: 'Secrets such as deploy tokens should not be stored in memory.', epistemic: 'fact', confidence: 0.9, evidence: user },
    { category: 'experience', content: 'vitest needs --pool=forks on this machine or it hangs.', epistemic: 'fact', confidence: 0.9, evidence: [{ kind: 'tool_result', ref: 's#3' }] },
    { category: 'preference', content: 'The user prefers short answers.', epistemic: 'fact', confidence: 0.9, evidence: user }
  ], { scopes });
  assert.deepEqual(rejected.map((item) => item.reason), ['meta', 'meta']);
  assert.equal(admitted.length, 2);
  assert.equal(admitted[1].status, 'active');
});

test('core and recalled memory lines say where a fact applies', async (t) => {
  const { buildCoreSnapshot } = await import('../src/core/memory/core-snapshot.js');
  const { writer, access, worker } = await setup(t);
  writer.save({ scope: USER, layer: 'L0', content: 'Prefers 4-space indentation in own code.' });
  writer.save({ scope: PROJECT, layer: 'L0', content: 'This repo uses 2-space indentation.' });
  await worker.drain();
  const { text } = buildCoreSnapshot(access, {});
  assert.match(text, /\(personal, all projects\) Prefers 4-space/);
  assert.match(text, /\(this project\) This repo uses 2-space/);
});

test('repo files contradicting a project fact mark it disputed: out of L0, flagged in search, cleared by a new version', async (t) => {
  const { buildCoreSnapshot, planSnapshotRefresh } = await import('../src/core/memory/core-snapshot.js');
  let next = { candidates: [], disputes: [] };
  const { writer, access, worker } = await setup(t, { extractor: async () => next });
  const fact = writer.save({ scope: PROJECT, layer: 'L0', category: 'domain', content: 'Unit tests run with `pnpm test:unit`.' });
  const userFact = writer.save({ scope: USER, layer: 'L0', content: 'Prefers pnpm for personal projects.' });
  await worker.drain();
  const frozen = buildCoreSnapshot(access, {});
  assert.match(frozen.text, /pnpm test:unit/);

  // A user remark cannot dispute; neither can a dispute against a personal fact.
  next = { candidates: [], disputes: [
    { id: fact.factId, reason: 'user said so', evidence: [{ kind: 'user_message', ref: 's1#0' }] },
    { id: userFact.factId, reason: 'file', evidence: [{ kind: 'tool_result', ref: 's1#1' }] }
  ] };
  worker.enqueueExtraction({ sessionId: 's1', scopes: { project: PROJECT, user: USER }, records: [{ index: 0, role: 'user', text: 'is pnpm test:unit right?' }] });
  await worker.drain();
  assert.equal(access.read(fact.factId).disputed, false);
  assert.equal(access.read(userFact.factId).disputed, false);

  next = { candidates: [], disputes: [{ id: fact.factId, reason: 'package.json has no test:unit script', evidence: [{ kind: 'tool_result', ref: 's2#1' }] }] };
  worker.enqueueExtraction({ sessionId: 's2', scopes: { project: PROJECT, user: USER }, records: [{ index: 1, role: 'tool', text: '{"scripts":{"test":"vitest"}} pnpm test:unit' }] });
  await worker.drain();
  assert.equal(access.read(fact.factId).disputed, true);
  assert.doesNotMatch(buildCoreSnapshot(access, {}).text, /pnpm test:unit/, 'disputed facts are not injected');
  assert.equal(planSnapshotRefresh(access, frozen).action, 'rebuild', 'a frozen fact that became disputed leaves the prefix');
  const hit = access.search('pnpm test:unit', { k: 5 }).find((item) => item.factId === fact.factId);
  assert.ok(hit?.disputed && /no test:unit script/.test(hit.disputeNote), 'still searchable, flagged');

  const current = access.read(fact.factId);
  writer.update({ factId: fact.factId, expectedRevision: current.revision, content: 'Unit tests run with `pnpm test` (vitest).' });
  assert.equal(access.read(fact.factId).disputed, false, 'a new version clears the dispute');
});

test('decay follows actual use: a cited L0 fact stays, an unused one is demoted; repeated use promotes', async (t) => {
  const { recordMemoryUse } = await import('../src/core/memory/index.js');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-memuse-'));
  let clock = Date.UTC(2026, 0, 1);
  const store = openMemoryDatabase(path.join(dir, 'memory.sqlite'), { now: () => clock });
  t.after(async () => { store.db.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const writer = createMemoryWriter(store, { principal: OWNER });
  writer.ensureOwner(USER);
  for (const purpose of PURPOSES) writer.grantPurpose({ scope: USER, purpose });
  const worker = createMemoryWorker(store, { principal: OWNER, backoffMs: () => 0, maintenanceIntervalMs: 86_400_000 });
  const layer = (id) => store.db.prepare('SELECT layer FROM mem_facts WHERE fact_id = ?').get(id).layer;
  const used = writer.save({ scope: USER, layer: 'L0', category: 'preference', content: 'Answers start with the conclusion.', confidence: 0.9 });
  const unused = writer.save({ scope: USER, layer: 'L0', category: 'preference', content: 'Prefers tabs in Makefiles.', confidence: 0.9 });
  const popular = writer.save({ scope: USER, category: 'preference', content: 'Prefers ripgrep over grep.', confidence: 0.9 });
  store.db.prepare('UPDATE mem_facts SET pinned = 0').run(); // as if promoted by the worker, not pinned by the user
  await worker.drain();

  clock += 400 * 86_400_000; // no new writes at all: only the periodic pass can notice
  assert.equal(recordMemoryUse(store, [used.factId, popular.factId]), 2);
  recordMemoryUse(store, [popular.factId]);
  recordMemoryUse(store, [popular.factId]);
  await worker.drain();
  assert.equal(layer(used.factId), 'L0', 'cited recently: stays');
  assert.equal(layer(unused.factId), 'L1', 'never used for 400 days: demoted');
  assert.equal(layer(popular.factId), 'L0', 'used 3 times recently: promoted without confirmations');
});

test('user-scope writes drop repo-relative clauses; repo-bound statements go to project (pending)', async () => {
  const { admitCandidates } = await import('../src/core/memory/admission.js');
  const ev = [{ kind: 'user_message', ref: 's#0' }];
  const admit = (content, scopeHint = 'user') => {
    const { admitted } = admitCandidates([{ category: 'preference', content, epistemic: 'fact', confidence: 0.9, scopeHint, evidence: ev }],
      { scopes: { user: USER, project: PROJECT }, projectNames: ['repo-alpha'] });
    return admitted[0];
  };
  const cases = [
    ["The user personally prefers 4-space indentation in their own code (outside this repo's 2-space convention).", 'The user personally prefers 4-space indentation in their own code.'],
    ['The user prefers 4-space indentation in personal code; in repo-alpha, follow the 2-space convention instead.', 'The user prefers 4-space indentation in personal code.'],
    ['The user prefers 4-space indentation in their own code, while repo-alpha uses 2-space indentation.', 'The user prefers 4-space indentation in their own code.'],
    ['我个人喜欢4空格缩进（本仓库用2空格）', '我个人喜欢4空格缩进'],
    ['The user prefers concise answers.', 'The user prefers concise answers.']
  ];
  for (const [input, expected] of cases) {
    const item = admit(input);
    assert.equal(item.scope.type, 'user', input);
    assert.equal(item.scopePending, false, input);
    assert.equal(item.content, expected);
  }
  const bound = admit('The user wants this repo to use tabs.');
  assert.equal(bound.scope.type, 'project');
  assert.equal(bound.scopePending, true);
});

test('a project fact shadows user facts by its current text, not by a closed-out old version', async (t) => {
  const { writer, access, worker } = await setup(t);
  const project = writer.save({ scope: PROJECT, content: 'Indent with tabs in this codebase.' });
  await new Promise((resolve) => setTimeout(resolve, 5));
  writer.update({ factId: project.factId, expectedRevision: project.revision, content: 'Indent with 2 spaces in this codebase.' });
  const user = writer.save({ scope: USER, content: 'Indent with tabs in this codebase.' });
  await worker.drain();
  assert.ok(access.search('indent tabs', { k: 5 }).some((item) => item.factId === user.factId));
});

// Item 1: Dream reconciliation (LLM) of the active facts in one scope.
const factRow = (store, id) => store.db.prepare(`SELECT f.status, f.disputed, f.dispute_note, f.confirm_count, v.content
  FROM mem_facts f JOIN mem_versions v ON v.fact_id = f.fact_id AND v.tx_to IS NULL AND v.valid_to_ms IS NULL WHERE f.fact_id = ?`).get(id);

test('reconciliation merges near-duplicates, supersedes stale facts and flags contradictions, keeping history', async (t) => {
  let calls = 0;
  let seen = null;
  const ids = {};
  const reconciler = async ({ facts }) => {
    calls += 1;
    seen = facts;
    const ref = (id) => facts.find((fact) => fact.factId === id)?.ref;
    return {
      merges: [{ keep: ref(ids.a), drop: [ref(ids.b)], content: 'The user prefers pnpm over npm.' }],
      supersedes: [{ old: ref(ids.e), new: ref(ids.f) }],
      conflicts: [{ ids: [ref(ids.c), ref(ids.d)], note: 'contradictory deploy days' }]
    };
  };
  const { store, writer, access, worker } = await setup(t, { reconciler });
  ids.a = writer.save({ scope: USER, content: 'The user prefers pnpm.' }).factId;
  ids.b = writer.save({ scope: USER, content: 'The user likes pnpm better than npm.' }).factId;
  ids.c = writer.save({ scope: USER, category: 'decision', content: 'Deploys go out on Fridays.' }).factId;
  ids.d = writer.save({ scope: USER, category: 'decision', content: 'Deploys never go out on Fridays.' }).factId;
  ids.e = writer.save({ scope: USER, category: 'domain', content: 'The user runs Node 20 locally.' }).factId;
  ids.f = writer.save({ scope: USER, category: 'domain', content: 'The user runs Node 22 locally.' }).factId;
  await worker.drain();
  assert.equal(calls, 1);
  assert.ok(seen.every((fact) => /^m\d+$/.test(fact.ref)), 'the model sees short refs, not fact ids');
  assert.equal(factRow(store, ids.b).status, 'invalidated');
  assert.equal(factRow(store, ids.a).content, 'The user prefers pnpm over npm.');
  assert.equal(factRow(store, ids.a).status, 'active');
  assert.equal(access.history(ids.a).length >= 2, true, 'rewrite keeps the old version');
  const lineage = (relation) => store.db.prepare('SELECT derived_fact_id AS d, source_fact_id AS s FROM mem_lineage WHERE relation = ?').all(relation)
    .map((row) => ({ ...row }));
  assert.deepEqual(lineage('merged'), [{ d: ids.a, s: ids.b }]);
  assert.equal(factRow(store, ids.e).status, 'invalidated');
  assert.deepEqual(lineage('superseded'), [{ d: ids.f, s: ids.e }]);
  for (const id of [ids.c, ids.d]) {
    assert.equal(factRow(store, id).disputed, 1);
    assert.match(factRow(store, id).dispute_note, /contradictory deploy days/);
  }
  // Nothing changed since: the next maintenance bucket does not call the model again.
  store.db.prepare("DELETE FROM mem_jobs WHERE kind = 'reconcile'").run();
  await worker.drain();
  assert.equal(calls, 1);
});

test('reconciliation re-checks versions, grants, tombstones and its lease at commit; input is bounded', async (t) => {
  let during = async () => {};
  let plan = () => ({});
  let seen = null;
  const reconciler = async ({ facts }) => { seen = facts; await during(); return plan(facts); };
  const { store, writer, worker } = await setup(t, { reconciler });
  const a = writer.save({ scope: USER, content: 'The user prefers dark mode.' }).factId;
  const b = writer.save({ scope: USER, content: 'The user likes a dark theme.' }).factId;
  const ref = (facts, id) => facts.find((fact) => fact.factId === id).ref;
  const rerun = async () => { store.db.prepare("DELETE FROM mem_jobs WHERE kind = 'reconcile'").run();
    store.db.prepare("DELETE FROM mem_meta WHERE key LIKE 'reconciled:%'").run(); return worker.drain(); };
  const reconcileResult = (results) => results.find((item) => item.job === 'reconcile');

  // 1. The dropped fact changed while the model was thinking: no merge.
  plan = (facts) => ({ merges: [{ keep: ref(facts, a), drop: [ref(facts, b)] }] });
  during = async () => { const rev = store.db.prepare('SELECT revision FROM mem_facts WHERE fact_id = ?').get(b).revision;
    writer.update({ factId: b, expectedRevision: rev, content: 'The user likes a dark theme in every editor.' }); during = async () => {}; };
  await rerun();
  assert.equal(factRow(store, b).status, 'active');

  // 2. Consolidation revoked during prepare: nothing is written.
  during = async () => { writer.revokePurpose({ scope: USER, purpose: 'consolidation' }); during = async () => {}; };
  const revoked = reconcileResult(await rerun());
  assert.equal(revoked.result.skipped, 'not_authorized');
  assert.equal(factRow(store, b).status, 'active');
  writer.grantPurpose({ scope: USER, purpose: 'consolidation' });

  // 3. A merged rewrite equal to deleted content is not resurrected.
  const gone = writer.save({ scope: USER, content: 'The user wants dark mode everywhere, always.' });
  writer.remove({ factId: gone.factId });
  plan = (facts) => ({ merges: [{ keep: ref(facts, a), drop: [ref(facts, b)], content: 'The user wants dark mode everywhere, always.' }] });
  await rerun();
  assert.equal(factRow(store, b).status, 'active');
  assert.equal(factRow(store, a).content, 'The user prefers dark mode.');

  // 4. Lease lost (another worker re-claimed the job): the stale commit is dropped.
  plan = (facts) => ({ merges: [{ keep: ref(facts, a), drop: [ref(facts, b)] }] });
  during = async () => { store.db.prepare("UPDATE mem_jobs SET lease_until_ms = lease_until_ms + 1 WHERE kind = 'reconcile' AND status = 'running'").run();
    during = async () => {}; };
  const lost = reconcileResult(await rerun());
  assert.equal(lost.result.skipped, 'lease_lost');
  assert.equal(factRow(store, b).status, 'active');

  // 5. Bounded input: at most 40 facts and ~6000 characters reach the model.
  for (let i = 0; i < 60; i += 1) writer.save({ scope: USER, content: `The user habit number ${i} is ${'x'.repeat(150)}` });
  plan = () => ({});
  await rerun();
  assert.ok(seen.length <= 40);
  assert.ok(seen.reduce((sum, fact) => sum + fact.content.length, 0) <= 6000);
});

test('re-extracting an old session cannot overwrite a newer belief (deleted preference stays gone)', async (t) => {
  let next = () => [];
  const { store, writer, access, worker } = await setup(t, { extractor: async (payload) => next(payload.known || []) });
  // Session A (old): the raw message is stored first.
  const old = writer.save({ scope: PROJECT, category: 'raw', layer: 'L2', content: 'please call me Captain in every reply',
    source: { kind: 'session', ref: 'sA#0' } });
  // Later the user deleted that preference; a newer fact records the change.
  const now = writer.save({ scope: USER, content: 'The user does not want to be addressed as Captain.' });
  const fresh = writer.save({ scope: PROJECT, category: 'raw', layer: 'L2', content: 'actually call me Admiral from now on',
    source: { kind: 'session', ref: 'sB#0' } });
  await worker.drain();
  const linked = (factId, content, evidenceId, ref) => [{ category: 'preference', content, epistemic: 'fact', confidence: 0.9,
    scopeHint: 'user', updates: factId, evidence: [{ kind: 'user_message', ref, factId: evidenceId }] }];
  // Full re-extraction of session A links its old statement to the newer fact.
  next = () => linked(now.factId, 'The user wants to be addressed as Captain in every reply.', old.factId, 'sA#0');
  worker.enqueueExtraction({ sessionId: 'sA', scopes: { project: PROJECT, user: USER }, records: [{ index: 0, role: 'user', text: 'please call me Captain in every reply', factId: old.factId }] });
  await worker.drain();
  assert.match(access.read(now.factId).content, /does not want/);
  // Evidence newer than the belief still updates it.
  next = () => linked(now.factId, 'The user wants to be addressed as Admiral.', fresh.factId, 'sB#0');
  worker.enqueueExtraction({ sessionId: 'sB', scopes: { project: PROJECT, user: USER }, records: [{ index: 0, role: 'user', text: 'actually call me Admiral from now on', factId: fresh.factId }] });
  await worker.drain();
  assert.match(access.read(now.factId).content, /Admiral/);
  assert.ok(store);
});

test('a paraphrase of a deleted fact is not re-created from evidence older than the delete', async (t) => {
  let next = () => [];
  const { store, writer, worker } = await setup(t, { extractor: async () => next() });
  const old = writer.save({ scope: PROJECT, category: 'raw', layer: 'L2', content: 'Hi! From now on please call me Captain in every reply.',
    source: { kind: 'session', ref: 'sA#0' } });
  const pref = writer.save({ scope: USER, content: 'The user prefers to be addressed as "Captain" in every reply.' });
  writer.remove({ factId: pref.factId });
  const candidate = (evidenceId, ref) => [{ category: 'preference', content: 'The user wants to be addressed as "Captain" in every reply.',
    epistemic: 'fact', confidence: 0.9, scopeHint: 'user', evidence: [{ kind: 'user_message', ref, factId: evidenceId }] }];
  const live = () => store.db.prepare(`SELECT COUNT(*) AS n FROM mem_facts f JOIN mem_versions v ON v.fact_id = f.fact_id
    AND v.tx_to IS NULL AND v.valid_to_ms IS NULL WHERE f.status IN ('active','candidate') AND v.content LIKE '%Captain%'
    AND f.layer <> 'L2'`).get().n;
  next = () => candidate(old.factId, 'sA#0');
  worker.enqueueExtraction({ sessionId: 'sA', scopes: { project: PROJECT, user: USER }, records: [{ index: 0, role: 'user', text: 'call me Captain', factId: old.factId }] });
  await worker.drain();
  assert.equal(live(), 0, 'old session evidence does not bring the deleted preference back');
  // Said again after the delete: that is a new decision by the user.
  const again = writer.save({ scope: PROJECT, category: 'raw', layer: 'L2', content: 'Actually, do call me Captain again please.',
    source: { kind: 'session', ref: 'sC#0' } });
  next = () => candidate(again.factId, 'sC#0');
  worker.enqueueExtraction({ sessionId: 'sC', scopes: { project: PROJECT, user: USER }, records: [{ index: 0, role: 'user', text: 'call me Captain again', factId: again.factId }] });
  await worker.drain();
  assert.equal(live(), 1);
});

test('reconciliation is not used up by an early run with too few facts; still at most one LLM call per interval', async (t) => {
  let calls = 0;
  const { writer, worker } = await setup(t, { reconciler: async () => { calls += 1; return {}; } });
  writer.save({ scope: USER, content: 'The user prefers concise answers.' });
  await worker.drain();
  assert.equal(calls, 0, 'one fact: nothing to reconcile');
  writer.save({ scope: USER, content: 'The user likes short, concise answers.' });
  await worker.drain();
  assert.equal(calls, 1, 'second fact in the same interval: reconciled');
  writer.save({ scope: USER, content: 'The user wants answers in English.' });
  await worker.drain();
  assert.equal(calls, 1, 'another change in the same interval waits for the next one');
});

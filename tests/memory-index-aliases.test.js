import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createSqliteMemoryEngine, closeRuntimeMemoryEngines } from '../src/core/memory/index.js';
import { createLlmWorkerHooks, recallSqliteMemory, getRuntimeMemoryEngine, kickMemoryWorker } from '../src/core/memory/runtime.js';
import { expandMemoryQuery } from '../src/core/memory-query-expansion.js';

function setup(t, generator, now) {
  const engine = createSqliteMemoryEngine({ filePath: ':memory:', workspaceRoot: 'demo', aliasGenerator: generator, now });
  t.after(() => engine.close());
  return engine;
}

test('alias jobs split scopes, exclude ungranted evidence, and never change canonical content', async t => {
  const requests = [];
  const e = setup(t, async batch => {
    requests.push(Object.values(batch));
    return { item0: batch.item0.includes('合并') ? ['reviewer', '审批人数', 'PR'] : 'typography', item99: 'injected' };
  });
  const project = e.scopes.project;
  const original = '合并请求至少需要两人批准。';
  const saved = e.writer.save({ scope: project, layer: 'L1', content: original, summary: '合并流程' });
  e.writer.save({ scope: e.scopes.user, layer: 'L1', content: 'The user likes a serif font.' });
  e.writer.save({ scope: project, layer: 'L2', content: 'raw session transcript' });
  const blocked = e.writer.save({ scope: project, layer: 'L1', content: 'private project policy' });
  e.writer.revokePurpose({ factId: blocked.factId, purpose: 'consolidation' });
  await e.worker.drain();
  await e.worker.drain();
  assert.deepEqual(requests.flat().sort(), [original, 'The user likes a serif font.'].sort());
  assert.equal(requests.length, 2);
  const [hit] = e.access.search('reviewer');
  assert.equal(hit.factId, saved.factId);
  assert.equal(hit.content, original);
  assert.equal(hit.summary, '合并流程');
  assert.deepEqual(e.access.search('injected'), []);
  const other = createSqliteMemoryEngine({ store: e.store, workspaceRoot: 'elsewhere' });
  assert.deepEqual(other.access.search('reviewer'), []);
  const off = createSqliteMemoryEngine({ store: e.store, workspaceRoot: 'demo',
    config: { memory: { sqlite: { llm_index_aliases: false } } } });
  assert.deepEqual(off.access.search('reviewer'), []);
  assert.equal(off.access.search('合并')[0].factId, saved.factId);
  e.writer.revokePurpose({ factId: saved.factId, purpose: 'retrieval' });
  assert.deepEqual(e.access.search('reviewer'), []);
});

test('edits and deletion invalidate alias hits immediately and deindex stale versions', async t => {
  const e = setup(t, async ({ item0 }) => ({ item0: item0.includes('blue') ? 'azure' : 'crimson' }));
  const { factId } = e.writer.save({ scope: e.scopes.project, layer: 'L1', content: 'Use blue for navigation.' });
  await e.worker.drain();
  assert.equal(e.access.search('azure').length, 1);
  e.writer.update({ factId, expectedRevision: 1, content: 'Use red for navigation.' });
  assert.deepEqual(e.access.search('azure'), []);
  await e.worker.drain();
  assert.equal(e.access.search('crimson').length, 1);
  e.writer.remove({ factId });
  assert.deepEqual(e.access.search('crimson'), []);
  await e.worker.drain();
  assert.equal(e.store.db.prepare('SELECT count(*) AS n FROM mem_alias_fts').get().n, 0);
});

test('shared worker drains use the right project for each batch and never expand hints twice', async t => {
  const batches = [];
  const generator = project => async facts => {
    batches.push([project, facts.item0]);
    return { item0: '依赖' };
  };
  const first = setup(t, generator('A'));
  const second = createSqliteMemoryEngine({ store: first.store, workspaceRoot: 'second', aliasGenerator: generator('B') });
  for (const [e, content] of [[first, 'First project convention'], [second, 'Second project convention']]) {
    e.writer.save({ scope: e.scopes.project, layer: 'L1', content });
  }
  await Promise.all([first, second].map(e => kickMemoryWorker(e, { keepAlive: true })));
  assert.deepEqual(batches, [['A', 'First project convention'], ['B', 'Second project convention']]);
  assert.equal(second.access.search('依赖').length, 1);
  assert.deepEqual(second.access.search('npm 依赖', { originalQuery: 'npm', turn: true }), []);
  assert.match(expandMemoryQuery('PR 需要几个 reviewer？', { aliasesOnly: true }), /合并请求/);
  assert.doesNotMatch(expandMemoryQuery('preview', { aliasesOnly: true }), /合并请求/);
});

test('revocation during inference wins, and failures retain lexical retrieval with a cooldown', async t => {
  let now = Date.now(), calls = 0, id;
  const e = setup(t, async () => {
    calls++;
    if (calls === 1) throw new Error('provider data must stay private');
    e.writer.revokePurpose({ factId: id, purpose: 'consolidation' });
    return { item0: 'stalehint' };
  }, () => now);
  id = e.writer.save({ scope: e.scopes.project, content: 'Deploy using Evergreen.', layer: 'L1' }).factId;
  const jobs = await e.worker.drain();
  assert.doesNotMatch(JSON.stringify(jobs), /provider data/);
  assert.equal(e.access.search('Evergreen').length, 1);
  await e.worker.drain();
  assert.equal(calls, 1);
  now += 301000;
  await e.worker.drain();
  assert.equal(calls, 2);
  assert.deepEqual(e.access.search('stalehint'), []);
});

test('automatic lookups use bounded background model hints, keep multi-fact results and never call a model on read', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-alias-'));
  t.after(async () => {
    closeRuntimeMemoryEngines();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const config = { model: { name: 'main', fast_name: 'lite', fast_enabled: true },
    memory: { enabled: true, sqlite: { path: path.join(dir, 'memory.sqlite'), llm_reconcile: false }, background_review: { enabled: true } } };
  const workspaceRoot = 'demo';
  let calls = 0;
  const complete = async (req) => {
    calls++;
    assert.equal(req.model, 'lite');
    assert.equal(req.maxRetries, 0);
    assert.ok(req.maxTokens <= 3072);
    const input = JSON.parse(req.messages[1].content);
    assert.equal(Object.keys(input).length, 3);
    return { text: JSON.stringify({ item0: 'reviewer token=private', item1: 'reviewer', item2: 'reviewer' }) };
  };
  const e = getRuntimeMemoryEngine({ config, workspaceRoot, complete });
  for (const text of ['Alpha', 'Bravo', 'Charlie']) {
    e.writer.save({ scope: e.scopes.project, layer: 'L1', content: text + ' requires approval' });
  }
  await e.worker.drain();
  const ask = query => recallSqliteMemory({ config, workspaceRoot, query });
  assert.equal(ask('reviewer').inject.retrieved.length, 2);
  assert.doesNotMatch(ask('reviewer').text, /reviewer|private/);
  assert.equal(ask('approval').inject.retrieved.length, 2);
  assert.equal(ask('list all approval').inject.retrieved.length, 3);
  assert.equal(calls, 1);
  assert.equal(createLlmWorkerHooks({ config: { memory: { background_review: { enabled: false } } } }).aliasGenerator, null);
});

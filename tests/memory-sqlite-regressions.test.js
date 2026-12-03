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

async function setup(t, { extractor } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-memreg-'));
  const store = openMemoryDatabase(path.join(dir, 'memory.sqlite'));
  t.after(async () => { store.db.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const writer = createMemoryWriter(store, { principal: OWNER });
  for (const scope of [USER, PROJECT]) {
    writer.ensureOwner(scope);
    for (const purpose of PURPOSES) writer.grantPurpose({ scope, purpose });
  }
  const access = createMemoryAccess(store, { principal: OWNER, defaultScopes: [PROJECT, USER] });
  const worker = createMemoryWorker(store, { extractor, backoffMs: () => 0 });
  return { store, writer, access, worker };
}

const workerFacts = (store) => store.db.prepare(`SELECT f.fact_id, f.scope_type, f.status, f.confirm_count, v.content
  FROM mem_facts f JOIN mem_versions v ON v.fact_id = f.fact_id AND v.tx_to IS NULL
  WHERE f.origin = 'worker' AND f.status IN ('active','candidate')`).all();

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

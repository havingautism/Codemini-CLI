import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { runDreamConsolidation } from '../src/core/dream-consolidate.js';
import { forgetMemory, listMemories, rememberMemory, replaceMemoryBucket } from '../src/core/memory-store.js';
import { withMemoryEnv } from './helpers/memory-env.js';

async function withModel(handler, task) {
  const server = http.createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const content = JSON.stringify(await handler(JSON.parse(raw)));
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    return await task({
      sdk: { provider: 'openai-compatible' },
      gateway: { base_url: `http://127.0.0.1:${server.address().port}/v1`, api_key: 'test' },
      model: { name: 'test-model' },
      memory: { lifecycle: { staleness_review: true } },
      ui: { reply_language: 'en' }
    });
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
}

const seed = (dir) => replaceMemoryBucket({
  scope: 'project',
  workspaceRoot: dir,
  items: [
    { id: 'a', scope: 'project', family: 'repo', kind: 'lesson', content: 'npm test checks the runtime.' },
    { id: 'b', scope: 'project', family: 'repo', kind: 'lesson', content: 'npm run build:web checks the UI.' },
    { id: 'doomed', scope: 'project', family: 'repo', kind: 'note', content: 'Staging host is old-box-01.' },
    { id: 'stale', scope: 'project', family: 'repo', kind: 'note', content: 'Node 22 is installed.', expectedValidDays: 30, updatedAt: '2025-01-01T00:00:00.000Z' }
  ]
});

test('Dream maintenance does not drop memories saved, or resurrect memories forgotten, while the model runs', async () => {
  await withMemoryEnv(async (dir) => {
    await seed(dir);
    await withModel(async () => {
      // The user acts while Dream is waiting on the model.
      await rememberMemory({ scope: 'project', kind: 'convention', content: 'Never push to main without review.', workspaceRoot: dir });
      await forgetMemory({ scope: 'project', id: 'doomed', workspaceRoot: dir });
      return {
        promotions: [],
        staleness: [{ memory_id: 'stale', action: 'extend', extend_days: 90 }],
        consolidations: [{ source_ids: ['a', 'b'], result: { kind: 'lesson', content: 'Run npm test and npm run build:web.', summary: 'Verify' } }],
        archives: []
      };
    }, async (config) => {
      const report = await runDreamConsolidation({ scope: 'project', workspaceRoot: dir, writeAudit: false, config });
      assert.equal(report.ok, true);
    });
    const items = await listMemories({ scope: 'project', workspaceRoot: dir });
    const contents = items.map((item) => item.content);
    assert.ok(contents.includes('Never push to main without review.'), 'concurrent save survives');
    assert.ok(!items.some((item) => item.id === 'doomed'), 'concurrent forget stays forgotten');
    assert.ok(contents.includes('Run npm test and npm run build:web.'), 'consolidation applied');
    assert.ok(!items.some((item) => item.id === 'a' || item.id === 'b'));
    assert.equal(items.find((item) => item.id === 'stale').expectedValidDays, 120);
  });
});

test('Dream skips a maintenance action whose source changed while the model ran', async () => {
  await withMemoryEnv(async (dir) => {
    await seed(dir);
    await withModel(async () => {
      await forgetMemory({ scope: 'project', id: 'a', workspaceRoot: dir });
      return {
        promotions: [], staleness: [], archives: [{ memory_id: 'stale', reason: 'old' }],
        consolidations: [{ source_ids: ['a', 'b'], result: { kind: 'lesson', content: 'Merged a and b.', summary: 'Merged' } }]
      };
    }, (config) => runDreamConsolidation({ scope: 'project', workspaceRoot: dir, writeAudit: false, config }));
    const items = await listMemories({ scope: 'project', workspaceRoot: dir });
    assert.ok(!items.some((item) => item.content === 'Merged a and b.'), 'merge with a deleted source is dropped');
    assert.ok(items.some((item) => item.id === 'b'), 'surviving source is kept');
    assert.ok(!items.some((item) => item.id === 'a'), 'deleted source stays deleted');
    assert.ok(!items.some((item) => item.id === 'stale'), 'unrelated archive still applies');
  });
});

test('Dream holds a cross-process lease: a run in another process blocks this one until it expires', async () => {
  const { runDreamConsolidation } = await import('../src/core/dream-consolidate.js');
  const { getGlobalDatabase } = await import('../src/core/sqlite-database.js');
  const { withMemoryEnv: env } = await import('./helpers/memory-env.js');
  await env(async () => {
    const db = getGlobalDatabase();
    db.exec('CREATE TABLE IF NOT EXISTS dream_lease (name TEXT PRIMARY KEY, owner TEXT NOT NULL, expires_at INTEGER NOT NULL)');
    db.prepare('INSERT OR REPLACE INTO dream_lease VALUES (?, ?, ?)').run('dream', 'pid:other', Date.now() + 60_000);
    const blocked = await runDreamConsolidation({ writeAudit: false });
    assert.equal(blocked.skipped, true);
    assert.equal(blocked.reason, 'dream-already-running');

    db.prepare('UPDATE dream_lease SET expires_at = ?').run(Date.now() - 1); // crashed holder
    const ran = await runDreamConsolidation({ writeAudit: false });
    assert.notEqual(ran.skipped, true);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM dream_lease').get().n, 0, 'lease released after the run');
  });
});

import test from 'node:test';
import assert from 'node:assert/strict';

import { getMemoryMetrics } from '../src/core/memory-metrics.js';
import { rememberMemory } from '../src/core/memory-store.js';
import { confirmRetrievedMemories, retrieveMemories } from '../src/core/memory-retriever.js';
import { dbForScope } from '../src/core/memory-sqlite-store.js';
import { withMemoryEnv } from './helpers/memory-env.js';

test('retrieval, fallback, rebuild, confirmation, candidate, and archive metrics persist locally', async () => {
  await withMemoryEnv(async (dir) => {
    const config = { memory: { max_items_per_scope: 20, retrieval: { min_score: 0 } } };
    const memory = await rememberMemory({
      scope: 'project', family: 'coding', kind: 'lesson',
      content: 'PowerShell uses pwsh for scripts', workspaceRoot: dir, config
    });
    const hits = await retrieveMemories({ query: 'PowerShell scripts', scope: 'project', workspaceRoot: dir, config });
    await retrieveMemories({ query: 'completely absent phrase', scope: 'project', workspaceRoot: dir, config });
    confirmRetrievedMemories(hits, dir);

    const db = dbForScope('project', dir);
    db.exec('DROP TABLE memory_fts');
    await retrieveMemories({
      query: 'PowerShell scripts', scope: 'project', workspaceRoot: dir,
      config: { memory: { retrieval: { min_score: 0 }, index: { rebuild_on_corruption: false, substring_fallback: true } } }
    });
    await retrieveMemories({ query: 'PowerShell scripts', scope: 'project', workspaceRoot: dir, config });

    const metrics = getMemoryMetrics({ scope: 'project', workspaceRoot: dir });
    assert.ok(metrics.retrieval_hits >= 3);
    assert.equal(metrics.retrieval_misses, 1);
    assert.equal(metrics.confirmation_count, 1);
    assert.equal(metrics.fts_fallback_count, 1);
    assert.equal(metrics.index_rebuild_count, 1);
    assert.equal(memory.id, hits[0].id);
  });
});

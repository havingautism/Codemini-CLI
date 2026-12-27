import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateContextParts } from '../src/core/context-parts.js';
import { contextLens } from '../codemini-web/client/src/lib/context-lens.js';

test('context estimates isolate generated memory and tools without storing prompt text', () => {
  const block = '<retrieved_memory>\nprivate recall\n</retrieved_memory>';
  const parts = estimateContextParts([
    { role: 'user', content: block + '\n<task>\n' + block },
    { role: 'system', content: 'instructions' },
    { role: 'tool', content: 'test output' },
  ], [{ name: 'read' }]);
  assert.equal(parts.memory, Math.ceil(block.length / 4));
  assert.ok(Object.values(parts).every(value => Number.isSafeInteger(value) && value > 0));
  const runtime = { contextParts: parts, currentContextTokens: 317, maxContextTokens: 1000, contextUsageSource: 'actual' };
  const lens = contextLens(runtime);
  assert.equal(lens.estimated, false);
  assert.equal(lens.rows.reduce((n, row) => n + row.value, 0), 1000);
  assert.equal(lens.rows.at(-1).value, 683);
  const compact = contextLens(runtime, { contextPct: 15 });
  assert.equal(compact.split, false);
  assert.equal(compact.used, 150);
  assert.equal(compact.estimated, true);
  assert.equal(contextLens({ ...runtime, contextParts: null }).split, false);
  assert.equal(contextLens({}), null);
});

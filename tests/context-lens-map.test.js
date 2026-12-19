import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateContextParts } from '../src/core/context-parts.js';
import { contextLens } from '../codemini-web/client/src/lib/context-lens.js';
import { collaborationGroups, flattenBranches, hasCollaboration } from '../codemini-web/client/src/lib/collaboration-map.js';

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

const tools = (...cards) => [{ type: 'tools', cards }];
const fork = { id: 'f', name: 'fork_task', status: 'done', arguments: { goal: 'review' } };
test('map keeps nesting, branch receipts, distinct turns and unfinished statuses', () => {
  const card = {
    name: 'run_subagent', id: 'a', status: 'done',
    arguments: JSON.stringify({ name: 'UI', tasks: [{ content: 'verify', status: 'pending' }] }),
    planRun: { phase: 'completed', steps: [{ usage: { inputTokens: 12, outputTokens: 5 },
      segments: tools(fork, { name: 'tasks', status: 'done', resultMeta: { newTodos: [{ content: 'verify', status: 'in_progress' }] } }) }] },
  };
  const messages = [{ role: 'you', id: '1' }, { segments: tools(fork) },
    { role: 'you', id: '2' }, { segments: tools(card, fork) }];
  assert.ok(hasCollaboration(messages, {}));
  const groups = collaborationGroups(messages, {});
  assert.deepEqual(groups.map(group => group.id), ['2', '1']);
  const [node] = groups[0].nodes;
  assert.equal(node.phase, 'returned');
  assert.equal(node.tokens, 17);
  assert.equal(node.todos[0].status, 'in_progress');
  assert.deepEqual(flattenBranches(groups[0].nodes).map(n => n.id), ['a', 'f']);
  assert.equal(node.children[0].kind, 'fork');
  assert.equal(hasCollaboration([{ segments: tools({ name: 'read' }) }], {}), false);
});

test('crew roster enriches dispatched workers and includes workers without a card', () => {
  const runtime = { crewWorkers: [{ id: 'w', name: 'A', integrated: true }], crewInFlightIds: ['w2'] };
  const groups = collaborationGroups([{ segments: tools({ id: 'c', name: 'run_subagent', arguments: { resume: 'w' } }) }], runtime);
  assert.deepEqual(groups[0].nodes.map(n => n.phase), ['merged', 'running']);
});

test('legacy plan steps show child costs without charging the aggregate to the summarizer', () => {
  const messages = [{ segments: tools({ name: 'create_plan', planRun: { steps: [
    { role: 'explorer', status: 'done', usage: { totalTokens: 350 } },
    { role: 'summarizer', status: 'done', usage: { totalTokens: 500 } },
  ] } }) }];
  assert.ok(hasCollaboration(messages, {}));
  const [group] = collaborationGroups(messages, {});
  assert.deepEqual(group.nodes.map(node => node.tokens), [350, 0]);
  assert.ok(group.nodes.every(node => node.phase === 'completed'));
});

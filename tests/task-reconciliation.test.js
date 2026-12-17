import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { applyTaskReconciliation, buildTaskReconciliation } from '../src/core/task-reconciliation.js';
import { describeAssignedTodos, updateAssignedTodos } from '../src/core/todo-state.js';
import { buildSubagentToolSegmentsFromMessages } from '../src/core/crew-worker-run.js';
import { extractToolResultMeta } from '../src/core/agent-loop.js';
import { createChatRuntime, runSubAgentTask } from '../src/core/chat-runtime.js';
import { createSession, loadSession } from '../src/core/session-store.js';
import { closeSqliteDatabasesForTests } from '../src/core/sqlite-database.js';
import { loadUiTranscriptFromSqlite } from '../src/core/session-sqlite-store.js';
import { RuntimeBridge } from '../codemini-web/lib/runtime-bridge.js';
import { reduceSessionTranscriptEvent } from '../codemini-web/client/src/lib/session-state.js';

const tasks = [
  { content: 'Read the fixture', status: 'in_progress' },
  { content: 'Pass regression tests', status: 'pending' },
];
const receipt = (id, name, text, status = 'done', extra = {}) => [
  { role: 'assistant', tool_calls: [{ id, function: { name } }] },
  { role: 'tool', tool_call_id: id, content: text, tool_status: status, ...extra },
];

test('formatted partial failure cannot supply checklist evidence', () => {
  const messages = receipt('partial', 'apply_patch', 'Patch stopped at b.txt', 'done', {
    tool_result_meta: extractToolResultMeta('apply_patch', { ok: false, partial: true }),
  });
  assert.equal(buildTaskReconciliation({ todos: tasks, messages }), null);
});

test('requires an exact excerpt from a successful scoped tool receipt', () => {
  const packet = buildTaskReconciliation({ todos: tasks, messages: [
    ...receipt('tasks', 'tasks', 'Both tasks are done.'),
    ...receipt('child', 'fork_task', 'Child insists all tests passed.'),
    ...receipt('skip', 'run', 'Tests skipped.', 'done', { tool_permission: { executed: false } }),
    ...receipt('read', 'read', 'Read sample.txt'),
    ...receipt('test', 'Bash', '[exit: 1]\nRegression tests failed'),
  ]});
  assert.deepEqual(packet.evidence.map(r => [r.id, r.success]), [['e1', true], ['e2', false]]);
  const valid = { taskId: 't1', evidence: [{ id: 'e1', quote: 'Read sample.txt' }] };
  assert.deepEqual(applyTaskReconciliation(packet, JSON.stringify({ completed: [
    valid,
    { taskId: 't2', evidence: [{ id: 'e2', quote: 'Regression tests failed' }] },
  ]}), tasks).map(t => t.status), ['completed', 'pending']);
  for (const invalid of [
    'Looks complete!',
    '{"completed":[]}',
    JSON.stringify({ completed: [valid, valid] }),
    JSON.stringify({ completed: [{ ...valid, evidence: [{ id: 'e1', quote: 'All tests passed' }] }] }),
    JSON.stringify({ completed: [{ ...valid, taskId: 't9' }] }),
  ]) assert.equal(applyTaskReconciliation(packet, invalid, tasks), null);
  assert.equal(applyTaskReconciliation(packet, JSON.stringify({ completed: [valid] }), tasks.toReversed()), null);
  assert.equal(buildTaskReconciliation({ todos: tasks, messages: receipt('memo', 'tasks', 'Everything is complete.') }), null);
  assert.equal(buildTaskReconciliation({ todos: tasks.map(t => ({ ...t, status: 'completed' })), messages: receipt('r', 'read', 'Read sample.txt') }), null);
});

const reply = (deltas, reason) => new Response(
  [...deltas.map(delta => ({ delta })), { delta: {}, finish_reason: reason }]
    .map(choice => `data: ${JSON.stringify({ choices: [{ index: 0, ...choice }] })}\n\n`).join('')
    + 'data: [DONE]\n\n',
  { headers: { 'content-type': 'text/event-stream' } },
);
const tool = (name, args, id) => reply([{ tool_calls: [{ index: 0, id, type: 'function',
  function: { name, arguments: JSON.stringify(args) },
}] }], 'tool_calls');

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-task-reconciliation-'));
  const originalDir = process.env.CODEMINI_GLOBAL_DIR;
  const originalFetch = globalThis.fetch;
  process.env.CODEMINI_GLOBAL_DIR = dir;
  t.after(async () => {
    globalThis.fetch = originalFetch;
    closeSqliteDatabasesForTests();
    if (originalDir === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = originalDir;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8 });
  });
  await fs.writeFile(path.join(dir, 'sample.txt'), 'fixture content checked');
  return { dir, config: {
    sdk: { provider: 'openai-compatible' },
    gateway: { base_url: 'http://127.0.0.1:9/v1', api_key: 'fixture', max_retries: 0, timeout_ms: 5000 },
    model: { name: 'fixture', reasoning_enabled: false },
    context: { project_context_enabled: false, project_instructions_enabled: false },
    execution: { mode: 'code', approval_mode: 'full_access', max_steps: 8 },
    memory: { enabled: false }, sandbox: { enabled: false },
  }, session: await createSession(dir) };
}

function isReconciliation(body) {
  return body.messages[0]?.content.includes('Reconcile an existing coding task checklist');
}

function mockReconciliation(body) {
  assert.equal(body.stream, undefined);
  assert.equal(body.tools, undefined);
  assert.equal(body.model, 'fixture');
  const { receipts } = JSON.parse(body.messages[1].content);
  const verified = receipts.find(r => r.name === 'read');
  assert.ok(verified?.success);
  assert.match(verified.text, /fixture content checked/);
  return Response.json({ choices: [{ message: { content: JSON.stringify({ completed: [
    { taskId: 't1', evidence: [{ id: verified.id, quote: 'fixture content checked' }] },
  ] }) }, finish_reason: 'stop' }] });
}

test('main task list is reconciled once and matches live and reopened Web / core state', async t => {
  const { dir, config, session } = await fixture(t);
  let modelTurns = 0;
  let reconciliations = 0;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (isReconciliation(body)) {
      reconciliations++;
      return mockReconciliation(body);
    }
    if (!body.stream) return Response.json({ choices: [{ message: { content: 'Fixture' } }] });
    if (++modelTurns === 1) return tool('tasks', { tasks }, 'todo-fixture');
    if (modelTurns === 2) return tool('read', { path: 'sample.txt' }, 'read-fixture');
    return reply([{ content: 'I read the fixture; tests are still open.' }], 'stop');
  };
  const runtime = await createChatRuntime({ config, session, workspaceRoot: dir, systemPrompt: 'Fixture.' });
  const done = Promise.withResolvers();
  let ui = { sessionMessagesById: {} };
  const bridge = new RuntimeBridge(runtime, {
    sessionId: session.id,
    onEvent(event) { ui = reduceSessionTranscriptEvent(ui, event); },
    onLifecycle(event) { if (event.status !== 'running') done.resolve(event.status); },
  });
  t.after(() => bridge.dispose());
  assert.equal(bridge.handleSubmitMessage({ text: 'Read the local fixture.' }).accepted, true);
  assert.equal(await done.promise, 'completed');
  assert.equal(modelTurns, 3);
  assert.equal(reconciliations, 1);
  const readCards = messages => messages.flatMap(m => (m.segments || []).flatMap(s => s.cards || []))
    .filter(card => card.name === 'tasks');
  const check = (messages) => {
    const cards = readCards(messages);
    assert.equal(cards.length, 1, JSON.stringify(cards));
    assert.deepEqual(cards[0].arguments.tasks.map(task => task.status), ['completed', 'pending']);
  };
  check(await bridge.getUiMessages());
  check(ui.sessionMessagesById[session.id] || []);
  await bridge.flushUiTranscript();
  check(loadUiTranscriptFromSqlite(session.id));
  const reopened = await loadSession(session.id);
  assert.deepEqual(reopened.todos.map(task => task.status), ['completed', 'pending']);
  assert.equal(reopened.messages.at(-1).task_reconciliation.todos[0].status, 'completed');
  assert.equal(reopened.messages.filter(m => m.role === 'tool').length, 2, 'no synthetic call in model history');
});

test('subagent can reconcile assigned tasks it never updated; bad reviewer response leaves them open', async t => {
  const { dir, config, session } = await fixture(t);
  for (const valid of [true, false]) {
    let turn = 0;
    let reconciliations = 0;
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      if (isReconciliation(body)) {
        reconciliations++;
        if (valid) return mockReconciliation(body);
        return Response.json({ choices: [{ message: { content: 'Everything is complete!' } }] });
      }
      return ++turn === 1 ? tool('read', { path: 'sample.txt' }, 'read-child')
        : reply([{ content: 'I read the fixture.' }], 'stop');
    };
    const output = await runSubAgentTask({
      role: 'explorer', task: 'Inspect fixtures.', initialTasks: tasks, parentSession: session,
      config, model: 'fixture', systemPrompt: 'Fixture.', tools: ['read'], workspaceRoot: dir,
    });
    assert.equal(turn, 2);
    assert.equal(reconciliations, 1);
    assert.match(output.text, /read the fixture/i);
    const snapshot = output.messages.at(-1)?.task_reconciliation;
    if (valid) assert.deepEqual(snapshot?.todos.map(t => t.status), ['completed', 'pending']);
    else assert.equal(snapshot, undefined);
    assert.equal(session.todos?.length || 0, 0, 'child did not modify parent checklist');
  }
});

test('parallel fork reconciliation is attached to its own Web card, not the parent', async t => {
  const { dir, config, session } = await fixture(t);
  let turn = 0;
  let reconciliations = 0;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (isReconciliation(body)) {
      reconciliations++;
      return mockReconciliation(body);
    }
    if (!body.stream) return Response.json({ choices: [{ message: { content: 'Fixture' } }] });
    if (++turn === 1) return tool('fork_task', { prompt: 'Inspect fixture.', tasks }, 'fork-fixture');
    if (turn === 2) {
      const prompt = body.messages.filter(m => m.role === 'user').at(-1)?.content;
      assert.match(prompt, /Update only this checklist/);
      assert.match(prompt, /\[in_progress\] Read the fixture/);
      // A fork reuses the parent's frozen tool schema, which has no `updates`.
      assert.doesNotMatch(prompt, /updates/);
      assert.match(prompt, /Send tasks with the full list/);
      const forkTasks = body.tools.find(item => item.function?.name === 'tasks')?.function.parameters;
      assert.equal(forkTasks?.properties.updates, undefined);
      assert.deepEqual(forkTasks?.required, ['tasks']);
    }
    if (turn === 2) return tool('tasks', { tasks }, 'fork-todos');
    if (turn === 3) return tool('read', { path: 'sample.txt' }, 'fork-read');
    if (turn === 4) return reply([{ content: 'Inspected the fixture.' }], 'stop');
    return reply([{ content: 'Received branch results.' }], 'stop');
  };
  const runtime = await createChatRuntime({ config, session, workspaceRoot: dir, systemPrompt: 'Fixture.' });
  const done = Promise.withResolvers();
  let ui = { sessionMessagesById: {} };
  const bridge = new RuntimeBridge(runtime, {
    sessionId: session.id,
    onEvent(event) { ui = reduceSessionTranscriptEvent(ui, event); },
    onLifecycle(event) { if (event.status !== 'running') done.resolve(event.status); },
  });
  t.after(() => bridge.dispose());
  assert.equal(bridge.handleSubmitMessage({ text: 'Check the file in parallel.' }).accepted, true);
  assert.equal(await done.promise, 'completed');
  assert.equal(turn, 5);
  assert.equal(reconciliations, 1);
  assert.equal(session.todos?.length || 0, 0);
  const check = (messages) => {
    const cards = messages.flatMap(m => (m.segments || []).flatMap(s => s.cards || []));
    assert.equal(cards.filter(c => c.name === 'tasks').length, 0, 'no leaked parent checklist');
    const fork = cards.find(c => c.id === 'fork-fixture');
    const checklist = fork?.planRun?.steps?.flatMap(step => step.segments.flatMap(s => s.cards || []))
      .filter(card => card.name === 'tasks');
    assert.equal(checklist?.length, 1);
    assert.deepEqual(checklist[0].arguments.tasks.map(task => task.status), ['completed', 'pending']);
  };
  check(await bridge.getUiMessages());
  check(ui.sessionMessagesById[session.id] || []);
  await bridge.flushUiTranscript();
  check(loadUiTranscriptFromSqlite(session.id));
});

test('assigned updates are atomic and preserve neighboring tasks even with duplicated titles', () => {
  const original = [tasks[0], tasks[0], tasks[1]];
  const first = updateAssignedTodos(original, [{ id: 2, status: 'completed' }]).todos;
  const next = updateAssignedTodos(first, [{ id: 3, status: 'in_progress' }]).todos;
  assert.deepEqual(next.map(item => item.status), ['in_progress', 'completed', 'in_progress']);
  for (const invalid of [
    [{ id: 1, status: 'completed' }, { id: 9, status: 'in_progress' }],
    [{ id: 1, status: 'completed' }, { id: 1, status: 'pending' }],
    [{ id: 1, status: 'success' }],
    [],
  ]) assert.ok(updateAssignedTodos(original, invalid).error);
  assert.deepEqual(original.map(item => item.status), ['in_progress', 'in_progress', 'pending']);
});

test('subagent claims and completes assigned items using scoped updates, without replacing the list', async t => {
  const { dir, config, session } = await fixture(t);
  session.todos = [{ content: 'Parent only', status: 'pending' }];
  let turn = 0;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    assert.ok(body.stream, 'no reconciliation call without receipts');
    assert.match(body.messages.find(item => item.role === 'user').content, /2\. \[pending\] Pass regression tests/);
    assert.match(body.messages.find(item => item.role === 'user').content, /tasks\(\{"updates"/, 'subagent schema exposes updates');
    assert.ok(body.tools.find(item => item.function?.name === 'tasks')?.function.parameters.properties.updates);
    switch (++turn) {
      case 1: return tool('tasks', { updates: [{ id: 2, status: 'in_progress' }] }, 'claim');
      case 2: return tool('tasks', { tasks: [{ content: 'Parent only', status: 'completed' }] }, 'replacement');
      case 3: return tool('tasks', { updates: [{ id: 1, status: 'completed' }] }, 'finish-one');
      default: return reply([{ content: 'First item completed, regression still open.' }], 'stop');
    }
  };
  const output = await runSubAgentTask({
    role: 'explorer', task: 'Inspect fixtures.', initialTasks: tasks, parentSession: session,
    config, model: 'fixture', systemPrompt: 'Fixture.', tools: ['tasks'], workspaceRoot: dir,
  });
  const cards = buildSubagentToolSegmentsFromMessages(output.messages)[0].cards;
  assert.deepEqual(cards.find(card => card.id === 'claim').resultMeta.newTodos.map(item => item.status),
    ['in_progress', 'in_progress']);
  assert.equal(cards.find(card => card.id === 'replacement').resultMeta.ok, false);
  assert.deepEqual(cards.find(card => card.id === 'finish-one').resultMeta.newTodos.map(item => item.status),
    ['completed', 'in_progress']);
  assert.deepEqual(session.todos, [{ content: 'Parent only', status: 'pending' }]);
  assert.equal(turn, 4);
});

test('assigned checklist guidance matches the schema the branch actually receives', () => {
  const subagent = describeAssignedTodos(tasks, true);
  assert.match(subagent, /tasks\(\{"updates"/);
  const fork = describeAssignedTodos(tasks, true, { itemUpdates: false });
  assert.doesNotMatch(fork, /updates/);
  assert.match(fork, /Send tasks with the full list/);
  assert.match(fork, /1\. \[in_progress\] Read the fixture/);
  assert.doesNotMatch(describeAssignedTodos(tasks, false, { itemUpdates: false }), /Send tasks|updates/);
  assert.equal(describeAssignedTodos([], true, { itemUpdates: false }), '');
});

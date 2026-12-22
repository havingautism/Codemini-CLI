import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createChatRuntime } from '../src/core/chat-runtime.js';
import { saveConfig } from '../src/core/config-store.js';
import { closeSqliteDatabasesForTests } from '../src/core/sqlite-database.js';
import { createSession } from '../src/core/session-store.js';
import { loadUiTranscriptFromSqlite, saveUiTranscriptToSqlite } from '../src/core/session-sqlite-store.js';
import { beginGoalState, normalizeGoalRequest, runGoalState } from '../src/core/goal-mode.js';
import { RuntimeBridge, loadPersistedUiMessages } from '../codemini-web/lib/runtime-bridge.js';
import { reduceSessionTranscriptEvent } from '../codemini-web/client/src/lib/session-state.js';

const stream = (deltas, finish_reason) => new Response(
  deltas.map(delta => `data: ${JSON.stringify({ choices: [{ index: 0, delta }] })}\n\n`).join('')
  + `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason }] })}\n\n`
  + 'data: [DONE]\n\n',
  { headers: { 'content-type': 'text/event-stream' } },
);

test('split Goal prose is rendered once live and in the saved transcript, across separate rounds', async t => {
  closeSqliteDatabasesForTests();
  const originalDir = process.env.CODEMINI_GLOBAL_DIR;
  const originalFetch = globalThis.fetch;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-goal-prose-'));
  process.env.CODEMINI_GLOBAL_DIR = dir;
  let bridge;
  t.after(async () => {
    globalThis.fetch = originalFetch;
    await bridge?.dispose();
    closeSqliteDatabasesForTests();
    if (originalDir === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = originalDir;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 6 });
  });
  const config = {
    sdk: { provider: 'openai-compatible' },
    gateway: { base_url: 'http://127.0.0.1:9/v1', api_key: 'fixture', max_retries: 0, timeout_ms: 5000 },
    model: { name: 'fixture', reasoning_enabled: false },
    context: { project_context_enabled: false, project_instructions_enabled: false },
    execution: { mode: 'normal', approval_mode: 'full_access', max_steps: 5 },
    memory: { enabled: false },
    sandbox: { enabled: false },
  };
  await saveConfig(config);
  await fs.writeFile(path.join(dir, 'sample.txt'), 'Verified locally.\n');
  const session = await createSession(dir);
  const prefix = 'ROUND_ONE_PREFIX. ';
  const suffix = 'ROUND_ONE_SUFFIX.';
  let streamed = 0;
  let judged = 0;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (!body.stream) {
      const judge = body.messages.some(m => typeof m.content === 'string' && m.content.includes('Independently assess a coding objective'));
      const content = judge ? JSON.stringify({ verdict: judged++ ? 'done' : 'continue', reason: 'Confirm both checks.',
        checks: [{ criterionId: 'c1', evidenceIds: JSON.parse(body.messages.at(-1).content).machineEvidence
          .filter(item => item.tool === 'read' && item.status === 'done').map(item => item.evidenceId) }],
      }) : 'Fixture Goal';
      return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] });
    }
    streamed += 1;
    if (streamed === 1) {
      return stream([
        { content: prefix },
        { tool_calls: [{ index: 0, id: 'fixture-read', type: 'function', function: {
          name: 'read', arguments: '{"path":"sample.txt"}',
        } }] },
        { content: suffix },
      ], 'tool_calls');
    }
    return stream([{ content: streamed === 2 ? 'ROUND_ONE_DONE.' : 'ROUND_TWO_DONE.' }], 'stop');
  };
  const runtime = await createChatRuntime({ config, session, workspaceRoot: dir, systemPrompt: 'Fixture.' });
  const done = Promise.withResolvers();
  const events = [];
  let ui = { sessionMessagesById: {} };
  bridge = new RuntimeBridge(runtime, {
    sessionId: session.id,
    onEvent(event) {
      events.push(event);
      ui = reduceSessionTranscriptEvent(ui, event);
    },
    onLifecycle(event) { if (event.status !== 'running') done.resolve(event.status); },
  });
  assert.equal(bridge.handleSubmitMessage({
    messageId: 'goal-fixture', goalState: { objective: 'Read and verify sample.txt.', roundLimit: 2 },
  }).accepted, true);
  assert.equal(await done.promise, 'completed');
  assert.equal(runtime.getGoalState().status, 'completed');
  assert.equal(runtime.getGoalState().iteration, 2);
  assert.ok(events.some(event => event.type === 'assistant:tool_call_delta'));
  const providers = events.filter(event => event.type === 'assistant:response')
    .filter(event => event.text.includes(prefix));
  assert.equal(providers.length, 1);
  assert.equal(providers[0].text, prefix + suffix);

  const check = (messages) => {
    const body = messages.flatMap(m => (m.segments || []).filter(seg => seg.type === 'text')).map(seg => seg.text).join('');
    for (const expected of [prefix, suffix, 'ROUND_ONE_DONE.', 'ROUND_TWO_DONE.']) {
      assert.equal(body.split(expected).length - 1, 1, body);
    }
    assert.ok(messages.some(m => (m.segments || []).some(seg => seg.type === 'tools'
      && seg.cards.some(card => card.id === 'fixture-read'))));
  };
  check(await bridge.getUiMessages());
  check(ui.sessionMessagesById[session.id] || []);
  await bridge.flushUiTranscript();
  check(loadUiTranscriptFromSqlite(session.id));
});

test('cold loads and reopened bridges restore retry acceptance on the matching legacy card only', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-goal-legacy-'));
  const previous = { dir: process.env.CODEMINI_GLOBAL_DIR, fetch: globalThis.fetch };
  process.env.CODEMINI_GLOBAL_DIR = dir;
  let bridge;
  t.after(async () => {
    globalThis.fetch = previous.fetch;
    await bridge?.dispose();
    closeSqliteDatabasesForTests();
    if (previous.dir === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous.dir;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 6 });
  });
  const session = await createSession(dir);
  const { goalState } = beginGoalState(session.id, normalizeGoalRequest({ objective: 'Verify report' }));
  globalThis.fetch = async () => Response.json({ choices: [{ message: { content: 'invalid' } }] });
  const { goalState: paused } = await runGoalState({
    session, goalState, signal: new AbortController().signal,
    config: { gateway: { base_url: 'http://127.0.0.1:9/v1' }, model: { name: 'fixture' } },
    execute: async () => ({ type: 'assistant', text: 'Denied', permissionReason: 'Permission denied: shell' }),
  });
  const history = { id: 'history', role: 'you', goalState: { id: 'previous', status: 'paused' } };
  const legacy = { id: 'current', role: 'you', goalState: {
    id: paused.id, status: 'paused', objective: paused.objective, reason: paused.permissionBlock,
  } };
  saveUiTranscriptToSqlite(session.id, [history, legacy]);
  bridge = new RuntimeBridge({ getCurrentSessionId: () => session.id, setRequestToolApproval() {} }, { sessionId: session.id });
  for (const messages of [loadPersistedUiMessages(session.id), await bridge.getUiMessages()]) {
    assert.deepEqual(messages[0], history);
    assert.equal(messages[1].goalState.retryAcceptance, true);
    assert.deepEqual(messages[1].goalState, paused);
    assert.equal(messages[1].goalState.pendingAcceptance, undefined);
  }
});

test('a rejected duplicate Goal does not submit, publish a message, or alter the active transcript', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-goal-rejected-'));
  const originalDir = process.env.CODEMINI_GLOBAL_DIR;
  process.env.CODEMINI_GLOBAL_DIR = dir;
  const events = [];
  const runtime = {
    getGoalState: () => ({ id: 'current-goal', status: 'active' }),
    getCurrentSessionId: () => 'duplicate-goal-fixture',
    setRequestToolApproval() {},
    submitMessage() { assert.fail('a rejected Goal must not reach the runtime'); },
  };
  const bridge = new RuntimeBridge(runtime, { sessionId: 'duplicate-goal-fixture', onEvent: event => events.push(event) });
  t.after(async () => {
    await bridge.dispose();
    closeSqliteDatabasesForTests();
    if (originalDir === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = originalDir;
    await fs.rm(dir, { recursive: true, force: true });
  });
  assert.equal(bridge.handleSubmitMessage({ messageId: 'rejected', goalState: { objective: 'Do something else' } }).code, 'GOAL_ALREADY_SET');
  assert.deepEqual(await bridge.getUiMessages(), []);
  assert.deepEqual(events, []);
});

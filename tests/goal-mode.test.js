import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createChatRuntime } from '../src/core/chat-runtime.js';
import { saveConfig } from '../src/core/config-store.js';
import { beginGoalState, normalizeGoalRequest, readGoalState, runGoalState } from '../src/core/goal-mode.js';
import { createSession, loadSession } from '../src/core/session-store.js';
import { closeSqliteDatabasesForTests } from '../src/core/sqlite-database.js';
import { RuntimeBridge } from '../codemini-web/lib/runtime-bridge.js';
import { reduceSessionEvent } from '../codemini-web/client/src/lib/session-state.js';

const sse = (data) => `data: ${JSON.stringify(data)}\n\n`;

test('a goal card uses the main model for work, Lite for evidence checks, and survives pause and resume', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-goal-'));
  const previousDir = process.env.CODEMINI_GLOBAL_DIR;
  const originalFetch = globalThis.fetch;
  let bridge;
  let reopened;
  closeSqliteDatabasesForTests();
  process.env.CODEMINI_GLOBAL_DIR = dir;
  try {
    const config = {
      sdk: { provider: 'openai-compatible' },
      gateway: { base_url: 'http://127.0.0.1:9/v1', api_key: 'test-key', timeout_ms: 3000, max_retries: 0 },
      model: { name: 'main-model', fast_name: 'lite-model', reasoning_enabled: false },
      context: { project_context_enabled: false, project_instructions_enabled: false },
      execution: { mode: 'normal', approval_mode: 'auto' },
      tools: { max_parallel_calls: 1 },
      memory: { enabled: false },
    };
    await saveConfig(config);
    await fs.writeFile(path.join(dir, 'result.txt'), 'expected verification value\n');
    const session = await createSession(dir);
    const options = { config, model: 'main-model', systemPrompt: 'Test.', workspaceRoot: dir };
    const runtime = await createChatRuntime({ ...options, session });
    const settled = Promise.withResolvers();
    const events = [];
    bridge = new RuntimeBridge(runtime, {
      sessionId: session.id,
      onEvent(event) {
        events.push(event);
        if (event.type === 'submit:done') settled.resolve(event.result);
      }
    });
    const calls = [];
    let workCalls = 0;
    let checks = 0;
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      const response = (content) => Response.json({ choices: [{ message: { content } }] });
      if (!body.stream) {
        if (!body.messages[0].content.startsWith('Independently assess')) return response('Goal Test');
        checks += 1;
        calls.push(body);
        if (checks === 2) assert.ok(bridge.handleGoalControl('pause', readGoalState(session.id).id).ok);
        return response(JSON.stringify(checks === 1
          ? { verdict: 'continue', reason: 'Confirm the file again.' }
          : { verdict: 'done', reason: 'File evidence matches.' }));
      }
      calls.push(body);
      const useTool = ++workCalls % 2 === 1;
      const delta = useTool
        ? { tool_calls: [{ index: 0, id: `goal-read-${workCalls}`, type: 'function',
          function: { name: 'read', arguments: JSON.stringify({ path: 'result.txt' }) } }] }
        : { content: 'Read the file.' };
      return new Response(
        sse({ choices: [{ index: 0, delta, finish_reason: null }] })
          + sse({ choices: [{ index: 0, delta: {}, finish_reason: useTool ? 'tool_calls' : 'stop' }] })
          + 'data: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } }
      );
    };

    assert.ok(bridge.handleSubmitMessage({
      goalState: { objective: 'Inspect result.txt', criteria: 'Find the expected verification value', constraints: 'Read only' },
    }).accepted);
    const result = await settled.promise;
    assert.equal(result.goalState.status, 'paused');
    assert.equal(result.goalState.iteration, 2);
    assert.equal(result.goalState.iterationLimit, 20);
    assert.equal(readGoalState(session.id).status, 'paused');
    assert.deepEqual(events.filter((event) => event.type === 'goal:card' && event.goalState.status === 'active')
      .map((event) => event.goalState.iteration), [1, 2]);
    const uiState = events.reduce(reduceSessionEvent, { sessionMessagesById: {}, sessionRuntimeById: {} });
    assert.ok(uiState.sessionMessagesById[session.id].some((message) => message.goalState?.status === 'paused'));

    reopened = await createChatRuntime({ ...options, session: await loadSession(session.id) });
    const resumed = await reopened.submitMessage({ resumeGoalId: result.goalState.id });
    assert.equal(resumed.goalState.status, 'completed');
    assert.equal(resumed.goalState.iterationLimit, 20);
    assert.equal(checks, 3);
    assert.ok(calls.filter((call) => call.stream).every((call) => call.model === 'main-model'));
    for (const check of calls.filter((call) => !call.stream)) {
      assert.equal(check.model, 'lite-model');
      assert.match(check.messages.at(-1).content, /expected verification value/);
      const payload = JSON.parse(check.messages.at(-1).content);
      assert.ok(payload.machineEvidence.some((item) => item.output.includes('expected verification value')));
      assert.equal(payload.constraints, 'Read only');
    }
    assert.equal(reopened.controlGoal('clear', result.goalState.id).status, 'cleared');
    assert.equal(readGoalState(session.id), null);

    // A different process leaves its goal active and exits before updating it.
    await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', `
      import { beginGoalState, normalizeGoalRequest } from './src/core/goal-mode.js';
      const started = beginGoalState(process.argv[1], normalizeGoalRequest({ objective: 'Recheck result.txt' }));
      if (!started.goalState) throw new Error(started.error);
    `, session.id], { cwd: process.cwd(), env: { ...process.env, CODEMINI_GLOBAL_DIR: dir } });
    assert.match(reopened.getGoalState().reason, /previous process stopped/);
    assert.equal(readGoalState(session.id).status, 'paused');
  } finally {
    await bridge?.dispose();
    await reopened?.dispose?.();
    globalThis.fetch = originalFetch;
    closeSqliteDatabasesForTests();
    if (previousDir === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previousDir;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  }
});

test('goal round budgets respect custom limits and allow explicitly unlimited runs', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-goal-budget-'));
  const previousDir = process.env.CODEMINI_GLOBAL_DIR;
  const originalFetch = globalThis.fetch;
  process.env.CODEMINI_GLOBAL_DIR = dir;
  try {
    const signal = new AbortController().signal;
    globalThis.fetch = async () => Response.json({ choices: [{ message: {
      content: JSON.stringify({ verdict: 'continue', reason: 'Keep collecting evidence.' })
    } }] });
    for (const value of [0, -1, 2.5, "20", Infinity]) {
      assert.equal(normalizeGoalRequest({ objective: 'Check output', roundLimit: value }), null);
    }
    for (const roundLimit of [2, null]) {
      const session = await createSession(dir);
      const request = normalizeGoalRequest({ objective: 'Check output', roundLimit });
      const { goalState } = beginGoalState(session.id, request);
      assert.equal(goalState.iterationLimit, roundLimit);
      const result = await runGoalState({
        session,
        goalState,
        signal,
        config: { gateway: { base_url: 'http://127.0.0.1:9/v1' }, model: { name: 'lite-model' } },
        shouldYield: () => session.messages.length === 42,
        execute: async ({ iteration }) => {
          const id = `inspect-${iteration}`;
          session.messages.push(
            { role: 'assistant', tool_calls: [{ id, function: { name: 'read' } }] },
            { role: 'tool', tool_call_id: id, tool_status: 'done', content: `Evidence ${iteration}` }
          );
          return { type: 'assistant', text: 'Inspected output.' };
        }
      });
      assert.equal(result.goalState.status, roundLimit === null ? 'paused' : 'exhausted');
      assert.equal(result.goalState.iteration, roundLimit ?? 21);
      const resumed = beginGoalState(session.id, { action: 'resume', id: goalState.id });
      assert.equal(resumed.goalState.iterationLimit, roundLimit === null ? null : 4);
    }
  } finally {
    globalThis.fetch = originalFetch;
    closeSqliteDatabasesForTests();
    if (previousDir === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previousDir;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  }
});

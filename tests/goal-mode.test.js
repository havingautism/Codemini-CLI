import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createChatRuntime } from '../src/core/chat-runtime.js';
import * as scheduled from '../src/core/scheduled-task-store.js';
import { executeScheduledRun } from '../src/core/scheduled-worker.js';
import { saveConfig } from '../src/core/config-store.js';
import { beginGoalState, normalizeGoalRequest, readGoalState, runGoalState } from '../src/core/goal-mode.js';
import { createSession, loadSession } from '../src/core/session-store.js';
import { loadSessionFromSqlite } from '../src/core/session-sqlite-store.js';
import { closeSqliteDatabasesForTests } from '../src/core/sqlite-database.js';
import { RuntimeBridge } from '../codemini-web/lib/runtime-bridge.js';
import { reduceSessionEvent } from '../codemini-web/client/src/lib/session-state.js';

const sse = (data) => `data: ${JSON.stringify(data)}\n\n`;

test('a scheduled session allows interactive takeover and a successful fallback clears attention', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-review-takeover-'));
  const original = { dir: process.env.CODEMINI_GLOBAL_DIR, fetch: globalThis.fetch };
  process.env.CODEMINI_GLOBAL_DIR = dir;
  let runtime;
  t.after(async () => {
    await runtime?.dispose();
    closeSqliteDatabasesForTests();
    globalThis.fetch = original.fetch;
    if (original.dir === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = original.dir;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 6 });
  });
  const config = {
    gateway: { base_url: 'http://127.0.0.1:9/v1', api_key: 'fixture', max_retries: 0 },
    sdk: { provider: 'openai-compatible' }, model: { name: 'fixture', reasoning_enabled: false },
    execution: { mode: 'normal', approval_mode: 'review', max_steps: 5 },
    sandbox: { enabled: false }, memory: { enabled: false },
  };
  await saveConfig(config);
  await fs.writeFile(path.join(dir, 'result.txt'), 'verified fixture');
  const shell = process.platform === 'win32' ? 'Powershell' : 'Bash';
  let sequence;
  let serial = 0;
  globalThis.fetch = async (_url, init) => {
    if (!JSON.parse(init.body).stream) return Response.json({ choices: [{ message: { content: 'fixture' } }] });
    const fn = sequence.shift();
    const delta = fn ? { tool_calls: [{ index: 0, id: 'tc-' + serial++, type: 'function', function: fn }] }
      : { content: 'Finished.' };
    return new Response(sse({ choices: [{ index: 0, delta, finish_reason: fn ? 'tool_calls' : 'stop' }] })
      + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  };
  const task = scheduled.saveScheduledTask({ name: 'Check result', prompt: 'Read result.txt', projectDir: dir,
    mode: 'normal', approvalMode: 'review', enabled: false, schedule: { type: 'interval', minutes: 5 } });
  scheduled.acquireScheduledWorker('test', process.pid);
  const ask = { name: shell, arguments: JSON.stringify({ command: 'fixture-inspect --token FAKE_REVIEW_ARGUMENT' }) };
  const run = async (calls) => {
    sequence = calls;
    scheduled.queueScheduledTask(task.id);
    const claimed = scheduled.claimScheduledRun('test');
    await executeScheduledRun(claimed);
    return scheduled.listScheduledRuns().find((item) => item.id === claimed.id);
  };
  const recovered = await run([ask, { name: 'read', arguments: JSON.stringify({ path: 'result.txt' }) }]);
  assert.equal(recovered.status, 'completed', recovered.error);
  const blocked = await run([ask]);
  assert.equal(blocked.status, 'needs_attention');
  const session = await loadSession(blocked.sessionId);
  assert.doesNotMatch(JSON.stringify(loadSessionFromSqlite(session.id)), /FAKE_REVIEW_ARGUMENT/);
  let approvals = 0;
  sequence = [ask];
  runtime = await createChatRuntime({ session, config, workspaceRoot: dir, systemPrompt: 'Fixture.',
    requestToolApproval: async () => { approvals++; return { approved: false }; } });
  await runtime.submitMessage({ text: 'Continue manually' });
  assert.equal(scheduled.getScheduledSessionInfo(session.id).status, 'continued');
  assert.equal(approvals, 1);
  // An exact rule can contain the same sensitive value as the denied command.
  config.permission = { shell: { 'fixture-inspect --token FAKE_REVIEW_ARGUMENT': 'deny' } };
  await saveConfig(config);
  await runtime.dispose();
  const goalSession = await createSession(dir);
  sequence = [ask];
  runtime = await createChatRuntime({ session: goalSession, config, workspaceRoot: dir, systemPrompt: 'Fixture.' });
  const result = await runtime.submitMessage({ goalState: { objective: 'Inspect the fixture', roundLimit: 1 } });
  const saved = readGoalState(goalSession.id);
  assert.equal(result.goalState.status, 'paused');
  assert.match(saved.reason, /Permission denied/);
  assert.doesNotMatch(JSON.stringify([saved, loadSessionFromSqlite(goalSession.id)]), /FAKE_REVIEW_ARGUMENT/);
});

test('a mistaken done verdict cannot use a previous success to clear a later permission block', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-unresolved-goal-'));
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  const originalFetch = globalThis.fetch;
  process.env.CODEMINI_GLOBAL_DIR = dir;
  t.after(async () => {
    globalThis.fetch = originalFetch;
    closeSqliteDatabasesForTests();
    if (previous === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 6 });
  });
  const session = await createSession(dir);
  const { goalState } = beginGoalState(session.id, normalizeGoalRequest({ objective: 'Save a file', roundLimit: 1 }));
  globalThis.fetch = async () => Response.json({ choices: [{ message: {
    content: JSON.stringify({ verdict: 'done', reason: 'Mistaken verdict.' }),
  } }] });
  const result = await runGoalState({ session, goalState, signal: new AbortController().signal,
    config: { gateway: { base_url: 'http://127.0.0.1:9/v1' }, model: { name: 'fixture' } },
    execute: async () => {
      session.messages.push(
        { role: 'assistant', tool_calls: [{ id: 'a', function: { name: 'read' } }, { id: 'b', function: { name: 'write' } }] },
        { role: 'tool', tool_call_id: 'a', tool_status: 'done', content: 'Unrelated success' },
        { role: 'tool', tool_call_id: 'b', tool_status: 'blocked', content: 'Permission denied' },
      );
      return { type: 'assistant', text: 'Blocked.', permissionReason: 'Permission denied' };
    },
  });
  assert.equal(result.goalState.status, 'paused');
  assert.equal(readGoalState(session.id).reason, 'Permission denied');
});

test('unattended goals persist permission blockers and can finish through allowed alternatives', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-goal-permission-'));
  const previousDir = process.env.CODEMINI_GLOBAL_DIR;
  const originalFetch = globalThis.fetch;
  process.env.CODEMINI_GLOBAL_DIR = dir;
  t.after(async () => {
    globalThis.fetch = originalFetch;
    closeSqliteDatabasesForTests();
    if (previousDir === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previousDir;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  });
  await fs.writeFile(path.join(dir, 'fixture.txt'), 'expected fallback evidence');
  const shell = process.platform === 'win32' ? 'Powershell' : 'Bash';
  for (const approval_mode of ['full_access', 'auto']) {
    const auto = approval_mode === 'auto';
    const config = {
      sdk: { provider: 'openai-compatible' },
      gateway: { base_url: 'http://127.0.0.1:9/v1', api_key: 'test-key', timeout_ms: 2000, max_retries: 0 },
      model: { name: 'main-model', fast_name: 'lite-model', reasoning_enabled: false },
      execution: { mode: 'normal', approval_mode },
      sandbox: { enabled: false, network: 'none' },
      memory: { enabled: false },
    };
    await saveConfig(config);
    const session = await createSession(dir);
    let work = 0;
    let judgePayload;
    let reviewCount = 0;
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      const response = (content) => Response.json({ choices: [{ message: { content } }] });
      if (!body.stream) {
        const prompt = body.messages[0].content;
        if (prompt.startsWith('Independently assess')) {
          judgePayload = JSON.parse(body.messages.at(-1).content);
          return response(JSON.stringify({ verdict: auto ? 'done' : 'continue', reason: 'Fixture verdict.' }));
        }
        if (prompt.startsWith('You evaluate tool operations')) {
          reviewCount++;
          return response(JSON.stringify({ risk: 'low', recommendation: 'deny', description: 'Fixture denial' }));
        }
        return response('Fixture title');
      }
      work++;
      const fn = work === 1
        ? { name: shell, arguments: JSON.stringify({ command: auto ? 'codemini-fixture-inspect' : 'git branch -D missing-fixture' }) }
        : work === 2 && auto ? { name: 'read', arguments: JSON.stringify({ path: 'fixture.txt' }) } : null;
      const delta = fn ? { tool_calls: [{ index: 0, id: `fixture-${work}`, type: 'function', function: fn }] }
        : { content: auto ? 'Read the local evidence.' : 'Blocked by a mandatory confirmation.' };
      return new Response(sse({ choices: [{ index: 0, delta, finish_reason: fn ? 'tool_calls' : 'stop' }] })
        + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
    };
    const runtime = await createChatRuntime({ config, session, systemPrompt: 'Fixture.',
      requestToolApproval: async () => assert.fail('Unattended goal tried to open an approval card') });
    try {
      const result = await runtime.submitMessage({ goalState: { objective: 'Verify the local fixture', roundLimit: 1 } });
      assert.equal(result.goalState.status, auto ? 'completed' : 'paused');
      assert.equal(result.goalState.iteration, 1);
      assert.equal(reviewCount, auto ? 1 : 0);
      assert.match(judgePayload.permissionReason, auto ? /Fixture denial/ : /explicit human confirmation/);
      if (!auto) assert.match(readGoalState(session.id).reason, /explicit human confirmation/);
      if (auto) assert.ok(judgePayload.machineEvidence.some(({ status, output }) => status === 'done' && /fallback evidence/.test(output)));
      const reloaded = await loadSession(session.id);
      assert.deepEqual(reloaded.messages.find(({ tool_call_id }) => tool_call_id === 'fixture-1').tool_permission, {
        source: auto ? 'model' : 'policy', reason: auto ? 'model_denied' : 'human_confirmation_required', executed: false,
      });
    } finally {
      await runtime.dispose();
    }
  }
});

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

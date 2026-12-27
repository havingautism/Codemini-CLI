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
import { resolveProfileConfig } from '../src/core/model-profiles.js';
import { beginGoalState, controlGoalState, normalizeGoalRequest, readGoalState, runGoalState } from '../src/core/goal-mode.js';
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
  assert.match(saved.permissionBlock, /Permission denied/);
  assert.equal(result.goalState.retryAcceptance, true);
  assert.match(result.goalState.permissionBlock, /Permission denied/);
  assert.doesNotMatch(JSON.stringify([saved, result.goalState, loadSessionFromSqlite(goalSession.id)]), /FAKE_REVIEW_ARGUMENT/);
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
          return response(JSON.stringify({ verdict: auto ? 'done' : 'continue', reason: 'Fixture verdict.',
            checks: [{ criterionId: judgePayload.criteria[0].id,
              evidenceIds: judgePayload.machineEvidence.filter(item => item.status === 'done' && item.tool === 'read').map(item => item.evidenceId) }],
          }));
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
          : { verdict: 'done', reason: 'File evidence matches.', checks: [{
              criterionId: 'c1',
              evidenceIds: JSON.parse(body.messages.at(-1).content).machineEvidence.filter(item => item.tool === 'read' && item.status === 'done').map(item => item.evidenceId),
            }] }));
      }
      calls.push(body);
      const useTool = ++workCalls % 2 === 1;
      const delta = useTool
        ? { tool_calls: [{ index: 0, id: `goal-read-${workCalls}`, type: 'function',
          function: { name: 'read', arguments: JSON.stringify({ path: 'result.txt' }) } }] }
        : { content: 'Read the file.\n<goal-handoff>\n## Milestone\nRead the fixture.\n## Verification\nExpected value present.\n## Next\nConfirm the fixture again.\n</goal-handoff>' };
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
      .map((event) => event.goalState.iteration), [1, 1, 2, 2]);
    assert.match(result.goalState.progressMarkdown, /Confirm the fixture again/);
    assert.match(calls.filter((call) => call.stream)[2].messages.at(-1).content, /Previous round's handoff/);
    const firstMarkdown = await fs.readFile(path.join(dir, 'goal-progress', result.goalState.id, 'round-1.md'), 'utf8');
    assert.match(firstMarkdown, /Confirm the fixture again/);
    assert.match(firstMarkdown, /r1-e1/);
    const uiState = events.reduce(reduceSessionEvent, { sessionMessagesById: {}, sessionRuntimeById: {} });
    assert.ok(uiState.sessionMessagesById[session.id].some((message) => message.goalState?.status === 'paused'));

    reopened = await createChatRuntime({ ...options, session: await loadSession(session.id) });
    const resumed = await reopened.submitMessage({ resumeGoalId: result.goalState.id });
    assert.equal(resumed.goalState.status, 'completed');
    assert.equal(resumed.goalState.iteration, 2);
    assert.equal(resumed.goalState.progressMarkdown, result.goalState.progressMarkdown);
    assert.equal(workCalls, 4, 'resume only retries the pending acceptance');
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

test('Goal validates successful citations for every criterion and retries only pending acceptance', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-goal-citations-'));
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  const originalFetch = globalThis.fetch;
  process.env.CODEMINI_GLOBAL_DIR = dir;
  t.after(async () => {
    globalThis.fetch = originalFetch;
    closeSqliteDatabasesForTests();
    if (previous === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous;
    await fs.rm(dir, {recursive: true, force: true, maxRetries: 8});
  });
  const config = {gateway: {base_url: 'http://127.0.0.1:9/v1'}, model: {name: 'fixture'}};
  const reply = content => Response.json({choices: [{message: {content}}]});
  const run = (session, goalState, execute) => runGoalState({session, goalState, config, execute, signal: new AbortController().signal});
  const emit = (session, name, status, id, content, executed = true) => session.messages.push(
    {role: 'assistant', tool_calls: [{id, function: {name, arguments: '{}'}}]},
    {role: 'tool', tool_call_id: id, tool_status: status, content, tool_permission: {executed}},
  );
  const session = await createSession(dir);
  const request = normalizeGoalRequest({objective: 'Check two fixtures', criteria: 'Verify A\nVerify B', roundLimit: null});
  const {goalState} = beginGoalState(session.id, request);
  globalThis.fetch = async (_url, init) => {
    const {criteria, machineEvidence} = JSON.parse(JSON.parse(init.body).messages.at(-1).content);
    assert.deepEqual(criteria.map(x => x.id), ['c1', 'c2']);
    assert.ok(!machineEvidence.some(x => ['tasks', 'run_subagent'].includes(x.tool) || x.output === 'not executed'));
    const refA = machineEvidence.find(x => x.output === 'A verified').evidenceId;
    const partial = machineEvidence.find(x => x.tool === 'apply_patch');
    if (partial) assert.equal(partial.status, 'error');
    const refB = machineEvidence.find(x => x.output === 'B verified')?.evidenceId
      || partial?.evidenceId || machineEvidence.find(x => x.output === 'B failed').evidenceId;
    return reply(JSON.stringify({verdict: 'done', reason: 'Fixture verdict', checks: [
      {criterionId: 'c1', evidenceIds: [refA]}, {criterionId: 'c2', evidenceIds: [refB]},
    ]}));
  };
  const result = await run(session, goalState, async ({iteration}, feedback) => {
    if (iteration === 1) {
      emit(session, 'tasks', 'done', 'progress', 'All done');
      emit(session, 'run_subagent', 'done', 'child', 'Worker claims all done');
      emit(session, 'read', 'done', 'a', 'A verified');
      for (let i = 0; i < 24; i++) emit(session, 'read', 'done', 'part-' + i, 'x'.repeat(1000));
      emit(session, 'read', 'error', 'b-failed', 'B failed');
      emit(session, 'apply_patch', 'done', 'partial', 'Patch stopped at b.txt');
      session.messages.at(-1).tool_result_meta = { ok: false };
      emit(session, 'read', 'done', 'not-executed', 'not executed', false);
    } else {
      assert.match(feedback, /Verify B/);
      const saved = readGoalState(session.id);
      assert.deepEqual(saved.citedEvidenceIds, ['r1-e1']);
      assert.equal(saved.progress.successfulReceipts.includes('r1-e27'), false);
      for (let i = 0; i < 80; i++) emit(session, 'read', 'done', 'later-' + i, 'y'.repeat(1000));
      emit(session, 'read', 'done', 'b', 'B verified');
    }
    return {type: 'assistant', text: 'Done'};
  });
  assert.equal(result.goalState.status, 'completed', result.goalState.reason);
  assert.equal(result.goalState.iteration, 2);
  assert.equal(result.goalState.iterationLimit, null);

  const retained = readGoalState(session.id).evidence;
  assert.equal(retained.length, 64);
  assert.equal(retained[0].evidenceId, 'r1-e1');
  assert.match(retained[1].output, /\[truncated\]/);
  assert.equal(retained.at(-2).output.length, 1000);
  const replacement = beginGoalState(session.id, normalizeGoalRequest({objective: 'Start a different goal'})).goalState;
  assert.deepEqual(replacement.citedEvidenceIds, []);
  assert.equal(replacement.progress, null);

  const first = await createSession(dir);
  const started = beginGoalState(first.id, normalizeGoalRequest({objective: 'Read A', roundLimit: 1})).goalState;
  let calls = 0;
  globalThis.fetch = async (_url, init) => {
    if (++calls === 1) return reply('invalid verdict');
    const {machineEvidence} = JSON.parse(JSON.parse(init.body).messages.at(-1).content);
    return reply(JSON.stringify({verdict: 'done', reason: 'A verified', checks: [{
      criterionId: 'c1', evidenceIds: [machineEvidence[0].evidenceId],
    }]}));
  };
  const paused = await run(first, started, async () => {
    emit(first, 'read', 'done', 'first-read', 'A verified');
    return {type: 'assistant', text: 'Done'};
  });
  assert.equal(paused.goalState.status, 'paused');
  const resumed = beginGoalState(first.id, {action: 'resume', id: started.id}).goalState;
  const completed = await run(first, resumed, async () => assert.fail('Acceptance retry must not redo execution'));
  assert.equal(completed.goalState.status, 'completed');
  assert.equal(completed.goalState.iteration, 1);
  assert.equal(completed.goalState.iterationLimit, 1);
});

test('Goal hands off at its per-round budget while a verifiable small Goal can finish in one round', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-goal-handoff-'));
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  const originalFetch = globalThis.fetch;
  process.env.CODEMINI_GLOBAL_DIR = dir;
  const runtimes = [];
  t.after(async () => {
    for (const runtime of runtimes) await runtime.dispose();
    globalThis.fetch = originalFetch;
    closeSqliteDatabasesForTests();
    if (previous === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8 });
  });

  const config = {
    gateway: { base_url: 'http://127.0.0.1:9/v1', api_key: 'fixture', max_retries: 0 },
    sdk: { provider: 'openai-compatible' }, model: { name: 'fixture', reasoning_enabled: false },
    execution: { mode: 'normal', approval_mode: 'auto', max_steps: 1 },
    sandbox: { enabled: false }, memory: { enabled: false },
  };
  await saveConfig(config);
  await fs.writeFile(path.join(dir, 'a.txt'), 'fixture-A');
  await fs.writeFile(path.join(dir, 'b.txt'), 'fixture-B');
  for (const files of [['a.txt', 'b.txt'], ['a.txt']]) {
    const session = await createSession(dir);
    const runtime = await createChatRuntime({ session, config, workspaceRoot: dir, systemPrompt: 'Fixture.' });
    runtimes.push(runtime);
    const calls = [];
    const touched = [];
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      const response = (content) => Response.json({ choices: [{ message: { content } }] });
      if (!body.stream) {
        if (!body.messages[0].content.startsWith('Independently assess')) return response('Goal');
        const { machineEvidence, criteria } = JSON.parse(body.messages.at(-1).content);
        calls.push('check');
        return response(JSON.stringify(machineEvidence.length < files.length
          ? { verdict: 'continue', reason: 'Read b.txt next.' }
          : { verdict: 'done', reason: 'Verified', checks: criteria.map((criterion, i) => ({
              criterionId: criterion.id, evidenceIds: [machineEvidence[i].evidenceId],
            })) }));
      }
      calls.push('work');
      const name = files[touched.length];
      assert.ok(name, 'a round cannot start another model step after its tool budget is used');
      if (touched.length) assert.match(body.messages.at(-1).content, /Read b.txt next/);
      touched.push(name);
      const tool_calls = [{ index: 0, id: 'tool-' + name, type: 'function',
        function: { name: 'read', arguments: JSON.stringify({ path: name }) } }];
      return new Response(sse({ choices: [{ index: 0, delta: { tool_calls }, finish_reason: 'tool_calls' }] })
        + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
    };
    const result = await runtime.submitMessage({
      goalState: { objective: 'Read the requested fixtures', criteria: files.join('\n'), roundLimit: null },
    });
    assert.equal(result.goalState.status, 'completed', result.goalState.reason);
    assert.equal(result.goalState.iteration, files.length);
    assert.deepEqual(calls, files.flatMap(() => ['work', 'check']));
    assert.match(result.goalState.progressMarkdown, /step limit|步数上限/i);
    assert.equal(readGoalState(session.id).progress.submitted, false);
    assert.deepEqual((await fs.readdir(path.join(dir, 'goal-progress', result.goalState.id))).sort(),
      files.map((_, index) => `round-${index + 1}.md`));
  }
});

test('a Goal can finish a milestone past 24 work steps before handing off to the next round', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-goal-milestone-'));
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  const originalFetch = globalThis.fetch;
  process.env.CODEMINI_GLOBAL_DIR = dir;
  let runtime;
  t.after(async () => {
    await runtime?.dispose();
    globalThis.fetch = originalFetch;
    closeSqliteDatabasesForTests();
    if (previous === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8 });
  });
  const config = {
    gateway: { base_url: 'http://127.0.0.1:9/v1', api_key: 'fixture', max_retries: 0 },
    sdk: { provider: 'openai-compatible' }, model: { name: 'fixture', reasoning_enabled: false },
    execution: { mode: 'normal', approval_mode: 'auto', max_steps: 40 },
    sandbox: { enabled: false }, memory: { enabled: false },
  };
  await saveConfig(config);
  for (let i = 1; i <= 26; i++) await fs.writeFile(path.join(dir, 'part-' + i + '.txt'), 'verified-' + i);
  const session = await createSession(dir);
  runtime = await createChatRuntime({ session, config, workspaceRoot: dir, systemPrompt: 'Fixture.' });
  let work = 0;
  let checks = 0;
  const handoff = 'Batch verified.\n<goal-handoff>\n## Milestone\nBatch A\n## Verification\nFirst 25 inspected\n## Blockers\nNone\n## Next\nRead the final part.\n## Remaining\nBatch B\n</goal-handoff>';
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    const answer = (content) => Response.json({ choices: [{ message: { content } }] });
    if (!body.stream) {
      if (!body.messages[0].content.startsWith('Independently assess')) return answer('Milestone');
      const { machineEvidence } = JSON.parse(body.messages.at(-1).content);
      checks++;
      if (checks === 1) {
        assert.equal(work, 26, 'no acceptance check before the milestone handoff');
        assert.ok(machineEvidence.some(item => item.output.includes('verified-25')));
        return answer(JSON.stringify({ verdict: 'continue', reason: 'Verify the remaining part.' }));
      }
      const final = machineEvidence.find(item => item.output.includes('verified-26'));
      assert.ok(final);
      return answer(JSON.stringify({ verdict: 'done', reason: 'Final part verified', checks: [
        { criterionId: 'c1', evidenceIds: [final.evidenceId] },
      ] }));
    }

    work++;
    let delta;
    if (work <= 25 || work === 27) {
      if (work === 27) {
        const prompt = body.messages.at(-1).content;
        assert.match(prompt, /Previous round's handoff/);
        assert.match(prompt, /Read the final part/);
        assert.match(prompt, /Verify the remaining part/);
      }
      const part = work === 27 ? 26 : work;
      delta = { tool_calls: [{ index: 0, id: 'part-' + part, type: 'function',
        function: { name: 'read', arguments: JSON.stringify({ path: 'part-' + part + '.txt' }) } }] };
    } else {
      assert.ok(work <= 28);
      delta = { content: work === 26 ? handoff : 'Completed without a handoff.' };
    }
    return new Response(sse({ choices: [{ index: 0, delta, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] })
      + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  };
  const result = await runtime.submitMessage({
    goalState: { objective: 'Read all fixture parts', criteria: 'Verify the final part', roundLimit: 4 },
  });
  assert.equal(result.goalState.status, 'completed', result.goalState.reason);
  assert.equal(result.goalState.iteration, 2);
  assert.equal(checks, 2);
  const { progress } = readGoalState(session.id);
  assert.equal(progress.submitted, false);
  assert.equal(progress.checkpoint.round, 1);
  assert.equal(progress.checkpoint.milestone, 'Batch A');
  assert.equal(progress.checkpoint.next, 'Read the final part.');
  assert.deepEqual(progress.successfulReceipts, ['r2-e1']);
  assert.match(result.goalState.progressMarkdown, /Last submitted handoff|上一份交接/);
});

test('Goal accepts the actual essays after a denied optional word count without executing or retrying the command', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-goal-essays-'));
  const previous = { dir: process.env.CODEMINI_GLOBAL_DIR, fetch: globalThis.fetch };
  process.env.CODEMINI_GLOBAL_DIR = dir;
  let runtime;
  t.after(async () => {
    await runtime?.dispose();
    globalThis.fetch = previous.fetch;
    closeSqliteDatabasesForTests();
    if (previous.dir === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous.dir;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8 });
  });
  const config = {
    sdk: { provider: 'openai-compatible' },
    gateway: { base_url: 'http://127.0.0.1:9/v1', api_key: 'fixture', max_retries: 0 },
    model: { name: 'fixture', reasoning_enabled: false },
    execution: { mode: 'code', approval_mode: 'auto', max_steps: 4 },
    permission: { shell: { 'fixture-forbidden-operation *': 'deny' } },
    sandbox: { enabled: false }, memory: { enabled: false },
  };
  await saveConfig(config);
  const session = await createSession(dir);
  const titles = ['雨后——初晴', '“春天”来了', '山里的夜晚'];
  const essays = titles.map(title => title + '\n' + '屋檐下的雨滴落在石阶上。'.repeat(100));
  const windows = process.platform === 'win32';
  let work = 0;
  let reviews = 0;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (!body.stream) {
      const reply = content => Response.json({ choices: [{ message: { content } }] });
      if (!body.messages[0].content.startsWith('Independently assess')) return reply('Fixture');
      reviews++;
      const packet = JSON.parse(body.messages.at(-1).content);
      assert.deepEqual(packet.machineEvidence, []);
      assert.match(packet.permissionReason, /invalid-structure/);
      assert.equal(packet.answer, essays.join('\n\n'));
      assert.doesNotMatch(packet.answer, /goal-handoff|Length/);
      assert.match(packet.agentReport, /## Milestone/);
      return reply(JSON.stringify({ verdict: 'done', reason: '三篇正文齐全。', delivery: 'text_only',
        deniedOperations: 'optional', checks: [{ criterionId: 'c1', quote: titles[0] }] }));
    }
    work++;
    assert.ok(work <= 2);
    if (work === 1) assert.match(body.messages.at(-1).content, /deliver the complete requested text/);
    const delta = work === 1 ? { content: essays[0], tool_calls: [{ index: 0, id: 'count', type: 'function',
      function: { name: windows ? 'Powershell' : 'Bash',
        arguments: JSON.stringify({ command: windows ? "Write-Output '雨后——初晴'.Length" : 'echo |' }) } }] }
      : { content: essays.slice(1).join('\n\n') + '\n<goal-handoff>\n## Milestone\n写作\n## Verification\n已检查\n## Next\n无\n</goal-handoff>' };
    return new Response(sse({ choices: [{ index: 0, delta, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] })
      + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  };
  runtime = await createChatRuntime({ config, session, workspaceRoot: dir, systemPrompt: 'Fixture.',
    requestToolApproval: async () => assert.fail('No elevated access') });
  const { goalState } = await runtime.submitMessage({ goalState: { objective: '写三篇作文，题材不限', autoContinue: true } });
  assert.equal(goalState.status, 'completed', goalState.reason);
  assert.equal(goalState.iteration, 1);
  assert.equal(work, 2);
  assert.equal(reviews, 1);
  const denied = (await loadSession(session.id)).messages.find(msg => msg.tool_call_id === 'count');
  assert.equal(denied.tool_status, 'blocked');
  assert.equal(denied.tool_permission.executed, false);
  assert.equal(readGoalState(session.id).permissionBlock, '');
});

test('Goal checks text citations per criterion, preserves them for review, and keeps external work gated', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-goal-text-'));
  const previous = { dir: process.env.CODEMINI_GLOBAL_DIR, fetch: globalThis.fetch };
  process.env.CODEMINI_GLOBAL_DIR = dir;
  t.after(async () => {
    globalThis.fetch = previous.fetch;
    closeSqliteDatabasesForTests();
    if (previous.dir === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous.dir;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8 });
  });
  const config = { gateway: { base_url: 'http://127.0.0.1:9/v1' }, model: { name: 'fixture' } };
  const reply = verdict => Response.json({ choices: [{ message: { content: JSON.stringify(verdict) } }] });
  const session = await createSession(dir);
  const start = request => beginGoalState(session.id, normalizeGoalRequest({ roundLimit: 1, ...request })).goalState;
  const run = (goalState, execute) => runGoalState({ session, goalState, config, execute, signal: new AbortController().signal });
  const text = 'Bonjour. Au revoir.\n<goal-handoff>\n## Next\nHANDOFF_ONLY\n</goal-handoff>';
  const translate = { objective: 'Translate into French', criteria: 'Hello\nGoodbye' };
  const done = { verdict: 'done', reason: 'Verified', delivery: 'text_only',
    checks: [{ criterionId: 'c1', quote: 'Bonjour' }, { criterionId: 'c2', quote: 'Au revoir' }] };
  for (const quote of ['HANDOFF_ONLY', 'invented', ' ']) {
    globalThis.fetch = async () => reply({ ...done, checks: [done.checks[0], { criterionId: 'c2', quote }] });
    const rejected = await run(start(translate), async () => ({ type: 'assistant', text }));
    assert.equal(rejected.goalState.status, 'exhausted');
    assert.match(rejected.goalState.reason, /Goodbye/);
  }
  globalThis.fetch = async () => reply({});
  const paused = await run(start(translate), async () => ({ type: 'assistant', text }));
  assert.equal(paused.goalState.retryAcceptance, true);
  const resumed = beginGoalState(session.id, { action: 'resume', id: paused.goalState.id }).goalState;
  globalThis.fetch = async (_url, { body }) => {
    const packet = JSON.parse(JSON.parse(body).messages.at(-1).content);
    assert.equal(packet.answer, 'Bonjour. Au revoir.');
    assert.deepEqual(packet.machineEvidence, []);
    return reply(done);
  };
  const completed = await run(resumed, async () => assert.fail('Do not repeat writing'));
  assert.equal(completed.goalState.status, 'completed');
  assert.equal(readGoalState(session.id).pendingAcceptance, null);

  // Only new verified criteria reset the stall counter. Earlier text cannot
  // fill gaps in a later answer, or sustain an unlimited run indefinitely.
  const permissionReason = 'Permission denied';
  let round = 0;
  globalThis.fetch = async () => reply({ ...done, deniedOperations: 'optional' });
  const stalled = await run(start({ ...translate, roundLimit: null }), async () => {
    round++;
    assert.ok(round <= 5);
    return { type: 'assistant', text: round === 1 ? 'Bonjour' : 'Au revoir',
      permissionReason: round === 1 ? permissionReason : '' };
  });
  assert.equal(stalled.goalState.status, 'paused');
  assert.equal(stalled.goalState.iteration, 5);
  assert.match(stalled.goalState.reason, /Hello/);
  assert.doesNotMatch(stalled.goalState.reason, /Permission denied/);
  controlGoalState(session.id, 'clear', stalled.goalState.id);

  const read = async () => {
    session.messages.push(
      { role: 'assistant', tool_calls: [{ id: 'a', function: { name: 'read' } }, { id: 'b', function: { name: 'Powershell' } }] },
      { role: 'tool', tool_call_id: 'a', tool_status: 'done', content: 'sample' },
      { role: 'tool', tool_call_id: 'b', tool_status: 'blocked', content: permissionReason, tool_permission: { executed: false } },
    );
    return { type: 'assistant', text: 'Read sample', permissionReason };
  };
  const external = { verdict: 'done', reason: 'Read', delivery: 'external', deniedOperations: 'optional',
    checks: [{ criterionId: 'c1', evidenceIds: ['r1-e1'] }] };
  globalThis.fetch = async () => reply(external);
  assert.equal((await run(start({ objective: 'Read sample' }), read)).goalState.status, 'completed');
  globalThis.fetch = async () => reply({ ...external, checks: [{ criterionId: 'c1', quote: 'Bonjour' }] });
  assert.equal((await run(start({ objective: 'Translate and save a file' }), async () => ({ type: 'assistant', text }))).goalState.status, 'exhausted');
  globalThis.fetch = async () => reply({ ...external, deniedOperations: 'required' });
  const blocked = await run(start({ objective: 'Read sample and run the command' }), read);
  assert.equal(blocked.goalState.status, 'paused');
  assert.equal(blocked.goalState.reason, permissionReason);
});

test('Goal continues independent authorized work after a shell structure denial and retries only a transient acceptance call', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-goal-error-recovery-'));
  const previousDir = process.env.CODEMINI_GLOBAL_DIR;
  const originalFetch = globalThis.fetch;
  process.env.CODEMINI_GLOBAL_DIR = dir;
  t.after(async () => {
    globalThis.fetch = originalFetch;
    closeSqliteDatabasesForTests();
    if (previousDir === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previousDir;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8 });
  });
  const config = {
    sdk: { provider: 'openai-compatible' },
    gateway: { base_url: 'http://127.0.0.1:9/v1', api_key: 'fixture', timeout_ms: 3000, max_retries: 1 },
    model: { name: 'fixture', reasoning_enabled: false },
    execution: { mode: 'normal', approval_mode: 'full_access', max_steps: 6 },
    permission: { shell: { 'fixture-forbidden-operation *': 'deny' } },
    sandbox: { enabled: false }, memory: { enabled: false },
  };
  await saveConfig(config);
  await fs.writeFile(path.join(dir, 'report.txt'), 'Independent existing acceptance report');
  const session = await createSession(dir);
  let work = 0;
  let checks = 0;
  let savedPacket;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    const reply = content => Response.json({ choices: [{ message: { content } }] });
    if (!body.stream) {
      if (!body.messages[0].content.startsWith('Independently assess')) return reply('Fixture title');
      const packet = JSON.parse(body.messages.at(-1).content);
      if (++checks === 1) {
        assert.match(packet.permissionReason, /cannot be checked \(invalid-structure\)/);
        assert.deepEqual(packet.machineEvidence, []);
        savedPacket = packet;
        return new Response('temporary gateway unavailable', { status: 503 });
      }
      if (checks === 2) {
        assert.deepEqual(packet, savedPacket, 'retry uses the identical persisted review packet');
        return reply(JSON.stringify({ verdict: 'continue', reason: 'Read the existing independent report.' }));
      }
      const verified = packet.machineEvidence.find(item => item.status === 'done' && /existing acceptance report/.test(item.output));
      assert.ok(verified);
      return reply(JSON.stringify({ verdict: 'done', reason: 'Independent report verified.',
        checks: [{ criterionId: 'c1', evidenceIds: [verified.evidenceId] }] }));
    }
    work++;
    const shell = process.platform === 'win32' ? 'Powershell' : 'Bash';
    let fn;
    if (work === 1) fn = { name: shell, arguments: JSON.stringify({ command: 'echo |' }) };
    if (work === 3) {
      const request = body.messages.findLast(msg => msg.role === 'user')?.content;
      assert.match(request, /Do not retry or work around the denied operation/);
      assert.match(request, /Read the existing independent report/);
      fn = { name: 'read', arguments: JSON.stringify({ path: 'report.txt' }) };
    }
    const delta = fn ? { tool_calls: [{ index: 0, id: 'recovery-' + work, type: 'function', function: fn }] }
      : { content: work === 2 ? 'Command denied; the independent report is still available.' : 'Checked the independent report.' };
    return new Response(sse({ choices: [{ index: 0, delta, finish_reason: fn ? 'tool_calls' : 'stop' }] })
      + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  };
  const runtime = await createChatRuntime({ config, session, workspaceRoot: dir, systemPrompt: 'Fixture.',
    requestToolApproval: async () => assert.fail('Goal must not request elevated permissions') });
  try {
    const result = await runtime.submitMessage({ goalState: { objective: 'Verify the existing report', roundLimit: 3 } });
    assert.equal(result.goalState.status, 'completed', result.goalState.reason);
    assert.equal(result.goalState.iteration, 2);
    assert.equal(work, 4, 'the acceptance retry did not execute any operation again');
    assert.equal(checks, 3);
    const denied = (await loadSession(session.id)).messages.find(msg => msg.tool_call_id === 'recovery-1');
    assert.equal(denied.tool_status, 'blocked');
    assert.deepEqual(denied.tool_permission, { source: 'policy', reason: 'permission_denied', executed: false });
  } finally {
    await runtime.dispose();
  }
});

test('a policy block can retry tool-free acceptance, not the denied operation', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-goal-review-after-denial-'));
  const previousDir = process.env.CODEMINI_GLOBAL_DIR;
  const originalFetch = globalThis.fetch;
  process.env.CODEMINI_GLOBAL_DIR = dir;
  t.after(async () => {
    globalThis.fetch = originalFetch;
    closeSqliteDatabasesForTests();
    if (previousDir === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previousDir;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8 });
  });
  const reason = 'blocked by dangerous command pattern';
  const config = { gateway: { base_url: 'http://127.0.0.1:9/v1' }, model: { name: 'fixture' } };
  const reply = content => Response.json({ choices: [{ message: { content } }] });

  for (const autoContinue of [true, false]) {
    const session = await createSession(dir);
    const { goalState } = beginGoalState(session.id, normalizeGoalRequest({ objective: 'Verify the report', autoContinue }));
    const states = [];
    let work = 0;
    const reviewPackets = [];
    globalThis.fetch = async (_url, { body }) => {
      const request = JSON.parse(body);
      assert.equal(request.tools?.length ?? 0, 0);
      const packet = JSON.parse(request.messages.at(-1).content);
      assert.equal(packet.permissionReason, reason);
      reviewPackets.push(packet);
      return reply('invalid verdict');
    };
    const run = (state, execute) => runGoalState({ session, goalState: state, config, execute,
      signal: new AbortController().signal, onState: state => states.push(state) });
    const { goalState: paused } = await run(goalState, async () => {
      work++;
      return { type: 'assistant', text: 'Denied.', permissionReason: reason };
    });
    assert.equal(work, 1);
    assert.equal(paused.status, 'paused');
    assert.equal(paused.retryAcceptance, true);
    assert.equal(paused.permissionBlock, reason);
    assert.notEqual(paused.reason, reason);
    assert.match(paused.reason, /no usable acceptance result|未返回有效的验收结果/);
    assert.equal(reviewPackets.length, autoContinue ? 3 : 1);
    assert.ok(reviewPackets.every(packet => JSON.stringify(packet) === JSON.stringify(reviewPackets[0])));
    assert.equal(states.some(state => state.recovering && state.checking), autoContinue);

    // A transport error must not multiply the number of review requests.
    const retry = beginGoalState(session.id, { action: 'resume', id: paused.id }).goalState;
    let requests = 0;
    globalThis.fetch = async (_url, { body }) => {
      const request = JSON.parse(body);
      assert.equal(request.tools?.length ?? 0, 0);
      assert.deepEqual(JSON.parse(request.messages.at(-1).content), reviewPackets[0]);
      requests++;
      return new Response('private gateway details', { status: 503 });
    };
    const { goalState: unavailable } = await run(retry, async () => assert.fail('must not replay execution'));
    assert.equal(requests, 3, 'gateway retries are independent of auto-continue');
    assert.equal(unavailable.iteration, paused.iteration);
    assert.equal(unavailable.retryAcceptance, true);
    assert.equal(unavailable.permissionBlock, reason);
    assert.match(unavailable.reason, /HTTP 503/);
    assert.doesNotMatch(unavailable.reason, /private gateway details/);

    const { goalState: resumed } = beginGoalState(session.id, { action: 'resume', id: paused.id });
    if (!autoContinue) {
      // A genuine blocker still pauses, without scheduling more activity.
      globalThis.fetch = async () => reply(JSON.stringify({ verdict: 'blocked', reason: 'Remaining work requires approval.' }));
      const { goalState: blocked } = await run(resumed, async () => assert.fail('must not replay execution'));
      assert.equal(blocked.iteration, paused.iteration);
      assert.equal(blocked.status, 'paused');
      assert.equal(blocked.retryAcceptance, undefined);
      assert.equal(blocked.reason, reason);
    } else {
      let checks = 0;
      globalThis.fetch = async () => ++checks === 1
        ? reply(JSON.stringify({ verdict: 'continue', reason: 'Read the independent fixture report.' }))
        : reply(JSON.stringify({ verdict: 'done', reason: 'Verified.', checks: [{ criterionId: 'c1', evidenceIds: ['r2-e1'] }] }));
      const { goalState: completed } = await run(resumed, async (state, feedback) => {
        assert.equal(state.iteration, 2, 'resume does not replay round 1');
        assert.match(feedback, /independent fixture report/);
        session.messages.push(
          { role: 'assistant', tool_calls: [{ id: 'read-report', function: { name: 'read', arguments: '{}' } }] },
          { role: 'tool', tool_call_id: 'read-report', tool_status: 'done', content: 'Verified.' },
        );
        return { type: 'assistant', text: 'Verified.' };
      });
      assert.equal(completed.status, 'completed');
      assert.equal(checks, 2);
    }
  }
});

test('Goal retries the saved review with fresh background profile timeouts independently of the main model', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-goal-profile-'));
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  process.env.CODEMINI_GLOBAL_DIR = dir;
  t.after(async () => {
    closeSqliteDatabasesForTests();
    if (previous === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8 });
  });
  const session = await createSession(dir);
  const background = { id: 'lite', model: 'judge', timeout_ms: 78000, max_retries: 3, max_output_tokens: 4096 };
  const config = resolveProfileConfig({
    gateway: { base_url: 'http://127.0.0.1:9/v1', timeout_ms: 45000, max_retries: 1 },
    model_profiles: { enabled: true, assignments: { main: 'main', background: 'lite', review: 'main' },
      profiles: [{ id: 'main', model: 'work', timeout_ms: 1500, max_retries: 0 }, background] },
  });
  const initial = beginGoalState(session.id, normalizeGoalRequest({ objective: 'Translate hello', roundLimit: 1 })).goalState;
  const controller = new AbortController();
  const run = (state, execute = () => assert.fail('must not replay work')) =>
    runGoalState({ session, goalState: state, config, signal: controller.signal, execute });
  const resume = () => beginGoalState(session.id, { action: 'resume', id: initial.id, autoContinue: true }).goalState;
  const timers = [];
  t.mock.method(AbortSignal, 'timeout', ms => {
    const attempt = new AbortController();
    timers.push({ ms, attempt });
    return attempt.signal;
  });
  const packets = [];
  const success = () => Response.json({ choices: [{ message: { content: JSON.stringify({
    verdict: 'done', delivery: 'text_only', reason: 'Correct', checks: [{ criterionId: 'c1', quote: 'Bonjour' }],
  }) } }] });
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.model, 'judge');
    assert.equal(body.max_tokens, 4096);
    assert.ok(!init.signal.aborted);
    packets.push(body.messages.at(-1));
    if (packets.length <= 2) {
      timers.at(-1).attempt.abort(new DOMException('expired', 'TimeoutError'));
      init.signal.throwIfAborted();
    }
    if (packets.length === 3) return new Response('private error', { status: 503 });
    if (packets.length <= 5) throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
    if (packets.length === 6) return Response.json({ choices: [{ message: { content: '' } }] });
    return success();
  });
  const first = await run(initial, () => ({ type: 'assistant', text: 'Bonjour' }));
  assert.equal(first.goalState.retryAcceptance, true);
  assert.match(first.goalState.reason, /ECONNRESET.*judge.*78.*3\/3/);
  assert.doesNotMatch(first.goalState.reason, /private error/);
  assert.equal(controller.signal.aborted, false);
  assert.deepEqual(timers.map(item => item.ms), [78000, 78000, 78000, 78000]);
  background.max_retries = 0;
  const zero = await run(resume());
  assert.match(zero.goalState.reason, /0\/0/);
  assert.equal(packets.length, 5);
  delete background.max_retries;
  delete background.timeout_ms;
  const final = await run(resume());
  assert.equal(final.goalState.status, 'completed', final.goalState.reason);
  assert.equal(final.goalState.iteration, 1);
  assert.deepEqual(timers.slice(4).map(item => item.ms), [78000, 45000, 45000]);
  assert.equal(packets.length, 7);
  for (const packet of packets) assert.deepEqual(packet, packets[0]);
});

test('Goal distinguishes output limits, broken JSON and cancellation without trusting partial verdicts', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-goal-review-errors-'));
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  process.env.CODEMINI_GLOBAL_DIR = dir;
  t.after(async () => {
    closeSqliteDatabasesForTests();
    if (previous === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8 });
  });
  const proof = JSON.stringify({ verdict: 'done', delivery: 'text_only', reason: 'OK',
    checks: [{ criterionId: 'c1', quote: 'Bonjour' }] });
  for (const provider of ['openai-compatible', 'anthropic']) {
    const session = await createSession(dir);
    const config = { sdk: { provider }, gateway: { base_url: 'http://127.0.0.1:9/v1', max_retries: 1 }, model: { name: 'fixture' } };
    const start = beginGoalState(session.id, normalizeGoalRequest({ objective: 'Translate hello', autoContinue: true })).goalState;
    const resume = () => beginGoalState(session.id, { action: 'resume', id: start.id }).goalState;
    const controller = new AbortController();
    let calls = 0;
    let work = 0;
    let stop = false;
    const run = goalState => runGoalState({ session, goalState, config, signal: controller.signal,
      execute: async () => { work++; return { type: 'assistant', text: 'Bonjour' }; },
      onState: state => { if (stop && state.checking && state.recovering) controller.abort(); },
    });
    const mock = t.mock.method(globalThis, 'fetch', async () => {
      if (++calls > 2) return new Response('not-json-private-response');
      const text = calls === 1 ? '' : proof;
      return provider === 'anthropic'
        ? Response.json({ content: [{ type: 'text', text }], stop_reason: 'max_tokens' })
        : Response.json({ choices: [{ message: { content: text }, finish_reason: 'length' }] });
    });
    const limited = await run(start);
    assert.equal(limited.goalState.retryAcceptance, true);
    assert.match(limited.goalState.reason, /输出上限|output limit/);
    assert.equal(calls, 2);
    const invalid = await run(resume());
    assert.match(invalid.goalState.reason, /JSON/);
    assert.doesNotMatch(invalid.goalState.reason, /private/);
    assert.equal(calls, 4);
    stop = true;
    const cancelled = await run(resume());
    assert.equal(cancelled.goalState.status, 'paused');
    assert.equal(cancelled.goalState.retryAcceptance, true);
    assert.equal(calls, 5);
    assert.equal(work, 1);
    mock.mock.restore();
  }
});

test('Goal pauses when the acceptance gateway asks to retry beyond the review budget', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-goal-rate-limit-'));
  const previous = { dir: process.env.CODEMINI_GLOBAL_DIR, fetch: globalThis.fetch };
  process.env.CODEMINI_GLOBAL_DIR = dir;
  t.after(async () => {
    globalThis.fetch = previous.fetch;
    closeSqliteDatabasesForTests();
    if (previous.dir === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous.dir;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 6 });
  });
  for (const provider of ['openai-compatible', 'anthropic']) {
    const session = await createSession(dir);
    const { goalState } = beginGoalState(session.id, normalizeGoalRequest({ objective: 'Verify', autoContinue: true }));
    let requests = 0;
    globalThis.fetch = async () => {
      requests++;
      return new Response('Rate limited', { status: 429, headers: { 'Retry-After': '120' } });
    };
    const { goalState: paused } = await runGoalState({
      session, goalState, signal: new AbortController().signal,
      config: { sdk: { provider }, gateway: { base_url: 'http://127.0.0.1:9/v1', timeout_ms: 60000 }, model: { name: 'fixture' } },
      execute: async () => ({ type: 'assistant', text: 'Ready for review.' }),
    });
    assert.equal(requests, 1, provider);
    assert.equal(paused.retryAcceptance, true);
    assert.match(paused.reason, /HTTP 429/);
  }
});

test('resuming pending acceptance after a failed pwsh command can recover without replaying it', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-goal-pwsh-'));
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  const originalFetch = globalThis.fetch;
  process.env.CODEMINI_GLOBAL_DIR = dir;
  t.after(async () => {
    globalThis.fetch = originalFetch;
    closeSqliteDatabasesForTests();
    if (previous === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8 });
  });
  const session = await createSession(dir);
  const config = { gateway: { base_url: 'http://127.0.0.1:9/v1' }, model: { name: 'fixture', fast_name: 'lite' } };
  const states = [];
  const run = (goalState, execute) => runGoalState({ session, goalState, config, execute,
    signal: new AbortController().signal, onState: state => states.push(state) });
  const start = beginGoalState(session.id, normalizeGoalRequest({ objective: 'Verify file', roundLimit: 2 })).goalState;
  const reply = content => Response.json({ choices: [{ message: { content } }] });
  globalThis.fetch = async () => reply('invalid verdict');
  const paused = await run(start, async () => {
    session.messages.push(
      { role: 'assistant', tool_calls: [{ id: 'pw', function: { name: 'pwsh', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'pw', tool_status: 'done', tool_result_meta: { ok: false }, content: 'exit 1' });
    return { type: 'assistant', text: 'Command failed' };
  });
  assert.equal(paused.goalState.status, 'paused');
  const resume = beginGoalState(session.id, { action: 'resume', id: start.id, autoContinue: true }).goalState;
  let reviews = 0;
  globalThis.fetch = async () => ++reviews === 1 ? reply('') : reply(JSON.stringify({
    verdict: 'done', reason: 'Verified', checks: [{ criterionId: 'c1', evidenceIds: ['r2-e1'] }],
  }));
  const result = await run(resume, async (state, feedback) => {
    assert.equal(state.iteration, 2);
    assert.match(feedback, /authorized alternative|已授权/);
    session.messages.push(
      { role: 'assistant', tool_calls: [{ id: 'read', function: { name: 'read', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'read', tool_status: 'done', content: 'Verified' });
    return { type: 'assistant', text: 'Verified' };
  });
  assert.equal(result.goalState.status, 'completed', result.goalState.reason);
  assert.equal(reviews, 2);
  assert.ok(states.some(state => state.iteration === 2 && state.status === 'active' && !state.checking));

  // An explicit zero disables timeout retries without aborting the parent turn.
  config.gateway.max_retries = 0;
  config.model.fast_timeout_ms = 600000;
  const next = beginGoalState(session.id, normalizeGoalRequest({ objective: 'Check again', autoContinue: true })).goalState;
  const deadline = new AbortController();
  const originalTimeout = AbortSignal.timeout;
  let firstTimer = true;
  t.mock.method(AbortSignal, 'timeout', ms => {
    if (!firstTimer) return originalTimeout(ms);
    firstTimer = false;
    assert.ok(ms > 590000 && ms <= 600000);
    return deadline.signal;
  });
  let requests = 0;
  globalThis.fetch = async (_url, init) => {
    requests++;
    deadline.abort(new DOMException('Review expired', 'TimeoutError'));
    init.signal.throwIfAborted();
    return reply('unexpected');
  };
  const expired = await run(next, async () => ({ type: 'assistant', text: 'Check again' }));
  assert.equal(requests, 1);
  assert.equal(expired.goalState.status, 'paused');
  assert.match(expired.goalState.reason, /timed out|验收超时/);
  assert.equal(readGoalState(session.id).acceptancePending, true);
});

test('Goal can diagnose a failed sibling after pending acceptance, then gets fresh retries after verified progress', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-goal-mixed-'));
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  process.env.CODEMINI_GLOBAL_DIR = dir;
  t.after(async () => {
    closeSqliteDatabasesForTests();
    if (previous === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8 });
  });
  const session = await createSession(dir);
  const config = { gateway: { base_url: 'http://127.0.0.1:9/v1' }, model: { name: 'fixture' } };
  const run = (goalState, execute) => runGoalState({ session, goalState, config, execute, signal: new AbortController().signal });
  const start = beginGoalState(session.id, normalizeGoalRequest({ objective: 'Verify files', roundLimit: 3, autoContinue: true })).goalState;
  let reviews = 0;
  const reply = content => Response.json({ choices: [{ message: { content } }] });
  t.mock.method(globalThis, 'fetch', async () => {
    if (++reviews === 1) return new Response('unauthorized', { status: 401 });
    if (reviews === 2) return reply('invalid verdict');
    if (reviews === 3) throw new DOMException('Gateway closed', 'AbortError');
    return reply(JSON.stringify({ verdict: reviews === 4 ? 'continue' : 'done', reason: 'Check next file',
      checks: [{ criterionId: 'c1', evidenceIds: [reviews === 4 ? 'r2-e1' : 'r3-e1'] }] }));
  });
  const paused = await run(start, async () => {
    session.messages.push(
      { role: 'assistant', tool_calls: ['a', 'b'].map(id => ({ id, function: { name: 'read' } })) },
      { role: 'tool', tool_call_id: 'a', tool_status: 'error', content: 'Missing file' },
      { role: 'tool', tool_call_id: 'b', tool_status: 'done', content: 'Other file' });
    return { type: 'assistant', text: 'One read failed.' };
  });
  assert.equal(paused.goalState.retryAcceptance, true);
  assert.match(paused.goalState.reason, /401/);
  const resumed = beginGoalState(session.id, { action: 'resume', id: start.id }).goalState;
  const rounds = [];
  const result = await run(resumed, async ({ iteration }, feedback) => {
    rounds.push(iteration);
    if (iteration === 2) assert.match(feedback, /authorized alternative|已授权/);
    if (rounds.length === 2) return { type: 'assistant', stopReason: 'incomplete_retries' };
    session.messages.push(
      { role: 'assistant', tool_calls: [{ id: 'verify', function: { name: 'read' } }] },
      { role: 'tool', tool_call_id: 'verify', tool_status: 'done', content: 'Verified ' + iteration });
    return { type: 'assistant', text: 'Verified' };
  });
  assert.equal(result.goalState.status, 'completed', result.goalState.reason);
  assert.deepEqual(rounds, [2, 3, 3]);
  assert.equal(reviews, 5);
});

test('Changing error text and repeating the same successful read cannot sustain an unlimited Goal', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-goal-error-stall-'));
  const previousDir = process.env.CODEMINI_GLOBAL_DIR;
  const originalFetch = globalThis.fetch;
  process.env.CODEMINI_GLOBAL_DIR = dir;
  t.after(async () => {
    globalThis.fetch = originalFetch;
    closeSqliteDatabasesForTests();
    if (previousDir === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previousDir;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8 });
  });
  const session = await createSession(dir);
  const { goalState } = beginGoalState(session.id, normalizeGoalRequest({ objective: 'Verify build', roundLimit: null }));
  globalThis.fetch = async () => Response.json({ choices: [{ message: { content:
    JSON.stringify({ verdict: 'continue', reason: 'Fixture verification still open.' }),
  } }] });
  const result = await runGoalState({ session, goalState, signal: new AbortController().signal,
    config: { gateway: { base_url: 'http://127.0.0.1:9/v1' }, model: { name: 'fixture' } },
    execute: async ({ iteration }) => {
      assert.ok(iteration < 5, 'must stop when no new success occurs');
      const read = 'read-' + iteration;
      const run = 'run-' + iteration;
      session.messages.push(
        { role: 'assistant', tool_calls: [{ id: read, function: { name: 'read', arguments: '{"path":"fixture.txt"}' } },
          { id: run, function: { name: 'Bash' } }] },
        { role: 'tool', tool_call_id: read, tool_status: 'done', content: 'Same unrelated read' },
        { role: 'tool', tool_call_id: run, tool_status: 'done', tool_result_meta: { ok: false },
          content: 'Different error message ' + iteration },
      );
      return { type: 'assistant', text: 'Not verified.' };
    },
  });
  assert.equal(result.goalState.status, 'paused');
  assert.equal(result.goalState.iteration, 4);
  assert.match(result.goalState.reason, /No new machine evidence/);
});

test('Goal work uses per-request retries, pauses on permanent or partial output, and preserves completed tools', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-goal-model-retry-'));
  const previousDir = process.env.CODEMINI_GLOBAL_DIR;
  const originalFetch = globalThis.fetch;
  process.env.CODEMINI_GLOBAL_DIR = dir;
  t.after(async () => {
    globalThis.fetch = originalFetch;
    closeSqliteDatabasesForTests();
    if (previousDir === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previousDir;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8 });
  });
  await fs.writeFile(path.join(dir, 'result.txt'), 'Read once, then continue from this receipt.');
  const config = {
    sdk: { provider: 'openai-compatible' },
    gateway: { base_url: 'http://127.0.0.1:9/v1', api_key: 'fixture', timeout_ms: 3000, max_retries: 2 },
    model: { name: 'fixture', reasoning_enabled: false },
    execution: { mode: 'normal', approval_mode: 'full_access', max_steps: 6 },
    sandbox: { enabled: false }, memory: { enabled: false },
  };
  await saveConfig(config);
  const stream = (delta, finishReason) => new Response(sse({ choices: [{ index: 0, delta, finish_reason: finishReason }] })
     + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  const reset = () => new TypeError('fetch failed', { cause: Object.assign(new Error('closed'), { code: 'ECONNRESET' }) });
  for (const scenario of ['recovery', 'rate-limit', 'permanent', 'partial', 'exhausted', 'long-rate-limit']) {
    const session = await createSession(dir);
    let requests = 0;
    let reads = 0;
    let reviews = 0;
    let sentBeforeFailure;
    let rateLimitedAt;
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      const respond = content => Response.json({ choices: [{ message: { content } }] });
      if (!body.stream) {
        if (!body.messages[0].content.startsWith('Independently assess')) return respond('Fixture title');
        reviews++;
        const { machineEvidence } = JSON.parse(body.messages.at(-1).content);
        assert.equal(machineEvidence.length, 1, scenario);
        return respond(JSON.stringify({ verdict: 'done', reason: 'Verified',
          checks: [{ criterionId: 'c1', evidenceIds: [machineEvidence[0].evidenceId] }] }));
      }
      if (++requests === 1) return stream({ tool_calls: [{ index: 0, id: 'read-once', type: 'function',
        function: { name: 'read', arguments: '{"path":"result.txt"}' } }] }, 'tool_calls');
      const receipt = body.messages.filter(item => item.role === 'tool' && item.tool_call_id === 'read-once');
      assert.equal(receipt.length, 1, scenario);
      assert.match(receipt[0].content, /Read once/);
      if (requests === 2) {
        sentBeforeFailure = init.body;
        if (scenario === 'permanent') return new Response('forbidden API key', { status: 401 });
        if (scenario.includes('rate-limit')) {
          rateLimitedAt = Date.now();
          return new Response('retry later', { status: 429,
            headers: { 'retry-after': scenario === 'rate-limit' ? '0.3' : '120' } });
        }
        if (scenario === 'partial') {
          const fragment = new TextEncoder().encode(sse({ choices: [{ index: 0, delta: { content: 'Incomplete response' } }] }));
          let chunks = 0;
          return new Response(new ReadableStream({ pull(controller) {
            if (++chunks === 1) controller.enqueue(fragment);
            else controller.error(reset());
          } }), { headers: { 'content-type': 'text/event-stream' } });
        }
        throw reset();
      }
      assert.equal(init.body, sentBeforeFailure, 'retry does not regenerate the prompt or replay tools');
      if (scenario === 'exhausted') throw reset();
      if (scenario === 'rate-limit') assert.ok(Date.now() - rateLimitedAt >= 290);
      return stream({ content: 'Read complete.' }, 'stop');
    };
    const runtime = await createChatRuntime({ config, session, workspaceRoot: dir, systemPrompt: 'Fixture.' });
    try {
      const result = await runtime.submitMessage({ goalState: {
        objective: 'Verify the saved result', roundLimit: 1, autoContinue: scenario === 'exhausted',
      } }, event => {
        if (event.type === 'tool:start' && event.name === 'read') reads++;
      });
      const recovered = scenario === 'recovery' || scenario === 'rate-limit';
      assert.equal(result.goalState.status, recovered ? 'completed' : 'paused', `${scenario}: ${result.goalState.reason}`);
      assert.equal(result.goalState.iteration, 1, scenario);
      assert.equal(requests, scenario === 'exhausted' ? 4 : recovered ? 3 : 2, scenario);
      assert.equal(reviews, recovered ? 1 : 0, scenario);
      assert.equal(reads, 1, scenario);
      const saved = await loadSession(session.id);
      assert.equal(saved.messages.filter(item => item.role === 'tool' && item.tool_call_id === 'read-once').length, 1, scenario);
      if (scenario === 'permanent') {
        assert.match(result.goalState.reason, /HTTP 401/);
        assert.doesNotMatch(result.goalState.reason, /forbidden API key/);
      }
      if (!recovered) {
        const interrupted = readGoalState(session.id);
        assert.equal(interrupted.executionPending, true, scenario);
        assert.equal(interrupted.evidence.length, 1, scenario);
      }
      if (scenario === 'permanent') {
        let resumedRequests = 0;
        globalThis.fetch = async (_url, init) => {
          const body = JSON.parse(init.body);
          if (body.stream) {
            resumedRequests++;
            assert.match(body.messages.findLast(item => item.role === 'user').content,
              /A previous execution was interrupted/);
            assert.equal(body.messages.filter(item => item.role === 'tool' && item.tool_call_id === 'read-once').length, 1);
            return stream({ content: 'The saved receipt verifies the result, with no replay.' }, 'stop');
          }
          if (!body.messages[0].content.startsWith('Independently assess')) {
            return Response.json({ choices: [{ message: { content: 'Fixture title' } }] });
          }
          const { machineEvidence } = JSON.parse(body.messages.at(-1).content);
          assert.equal(machineEvidence.length, 1);
          return Response.json({ choices: [{ message: { content: JSON.stringify({
            verdict: 'done', reason: 'Saved tool receipt verified.',
            checks: [{ criterionId: 'c1', evidenceIds: [machineEvidence[0].evidenceId] }],
          }) } }] });
        };
        const resumed = await runtime.submitMessage({ resumeGoalId: result.goalState.id });
        assert.equal(resumed.goalState.status, 'completed', resumed.goalState.reason);
        assert.equal(resumed.goalState.iteration, 2, 'explicit resume after the original round cap works');
        assert.equal(resumedRequests, 1);
        assert.equal((await loadSession(session.id)).messages.filter(item => item.role === 'tool').length, 1);
      }
    } finally {
      await runtime.dispose();
    }
  }
});

test('opt-in Goal resumes an interrupted answer on the same round without rerunning tools', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-goal-auto-continue-'));
  const previousDir = process.env.CODEMINI_GLOBAL_DIR;
  const originalFetch = globalThis.fetch;
  process.env.CODEMINI_GLOBAL_DIR = dir;
  t.after(async () => {
    globalThis.fetch = originalFetch;
    closeSqliteDatabasesForTests();
    if (previousDir === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previousDir;
    await fs.rm(dir, { recursive: true, force: true });
  });
  assert.equal(normalizeGoalRequest({ objective: 'Check the fixture' }).autoContinue, false);
  assert.equal(normalizeGoalRequest({ objective: 'Check the fixture', autoContinue: 'true' }), null);
  await fs.writeFile(path.join(dir, 'receipt.txt'), 'DONE ONCE');
  const config = {
    sdk: { provider: 'openai-compatible' },
    gateway: { base_url: 'http://127.0.0.1:9/v1', api_key: 'fixture', timeout_ms: 3000 },
    model: { name: 'fixture', reasoning_enabled: false },
    execution: { mode: 'normal', approval_mode: 'full_access', max_steps: 6 },
    sandbox: { enabled: false }, memory: { enabled: false },
  };
  await saveConfig(config);
  for (const scenario of ['provider-abort', 'premature-close', 'socket', 'eof', 'length', 'tool-fragment', 'limit', 'manual-stop', '401', 'retry-after', 'review-invalid']) {
    const session = await createSession(dir);
    const mixedBatch = scenario === 'provider-abort';
    const controller = new AbortController();
    let requests = 0;
    let reads = 0;
    let reviews = 0;
    let recoveries = 0;
    const frames = (delta, finish = null) => sse({ choices: [{ index: 0, delta, finish_reason: finish }] });
    const stream = payload => new Response(payload, { headers: { 'content-type': 'text/event-stream' } });
    const call = (id, args) => ({ tool_calls: [{ index: 0, id, type: 'function',
      function: { name: 'read', arguments: args } }] });
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      const respond = content => Response.json({ choices: [{ message: { content } }] });
      if (!body.stream) {
        if (!body.messages[0].content.startsWith('Independently assess')) return respond('Fixture title');
        reviews++;
        if (scenario === 'review-invalid' && reviews === 1) return respond('Not parseable');
        const { machineEvidence } = JSON.parse(body.messages.at(-1).content);
        assert.deepEqual(machineEvidence.map(item => item.status), mixedBatch ? ['error', 'done'] : ['done'], scenario);
        return respond(JSON.stringify({ verdict: 'done', reason: 'Verified',
          checks: [{ criterionId: 'c1', evidenceIds: [machineEvidence.at(-1).evidenceId] }] }));
      }
      if (++requests === 1) {
        const batch = call('read-once', '{"path":"receipt.txt"}');
        if (mixedBatch) {
          batch.tool_calls[0].index = 1;
          batch.tool_calls.unshift(call('missing', '{"path":"missing.txt"}').tool_calls[0]);
        }
        return stream(frames(batch, 'tool_calls') + 'data: [DONE]\n\n');
      }
      if (mixedBatch) assert.equal(body.messages.filter(item => item.role === 'tool' && item.tool_call_id === 'missing').length, 1);
      assert.equal(body.messages.filter(item => item.role === 'tool' && item.tool_call_id === 'read-once').length, 1);
      if (requests === 2 || scenario === 'limit') {
        if (scenario === 'review-invalid') return stream(frames({ content: 'Verified with the earlier receipt.' }, 'stop') + 'data: [DONE]\n\n');
        if (scenario === '401') return new Response('Unauthorized', { status: 401 });
        if (scenario === 'retry-after') return new Response('Retry later', { status: 429, headers: { 'retry-after': '120' } });
        if (scenario === 'tool-fragment') return stream(frames(call('not-authorized-by-stream', '{"path":"receipt.txt"}')));
        const fragment = frames({ content: 'Partial draft, not proof.' }, scenario === 'length' ? 'length' : null);
        if (scenario === 'length') return stream(fragment + 'data: [DONE]\n\n');
        if (['provider-abort', 'premature-close', 'socket'].includes(scenario)) {
          let delivered = false;
          return stream(new ReadableStream({ pull(output) {
            if (delivered) output.error(scenario === 'provider-abort' ? new DOMException('Gateway closed', 'AbortError')
              : Object.assign(new Error('closed'), { code: scenario === 'socket' ? 'ECONNRESET' : 'ERR_STREAM_PREMATURE_CLOSE' }));
            else { delivered = true; output.enqueue(new TextEncoder().encode(fragment)); }
          } }));
        }
        return stream(fragment);
      }
      assert.match(body.messages.findLast(item => item.role === 'user').content, /Continue from the interruption/);
      assert.equal(body.messages.some(item => item.tool_calls?.some(call => call.id === 'not-authorized-by-stream')), false);
      if (scenario !== 'tool-fragment') assert.ok(body.messages.some(item => item.role === 'assistant' && item.content === 'Partial draft, not proof.'));
      return stream(frames({ content: 'Verified with the earlier receipt.' }, 'stop') + 'data: [DONE]\n\n');
    };
    const runtime = await createChatRuntime({ config, session, workspaceRoot: dir, systemPrompt: 'Fixture.' });
    try {
      const result = await runtime.submitMessage({
        goalState: { objective: 'Verify the saved result', roundLimit: 1, autoContinue: true },
        abortSignal: controller.signal
      }, event => {
        if (event.type === 'goal:state' && event.goalState.recovering) {
          recoveries++;
          if (scenario === 'manual-stop') controller.abort();
        }
        if (event.type === 'tool:start' && event.name === 'read') reads++;
      });
      const done = ['provider-abort', 'premature-close', 'socket', 'eof', 'length', 'tool-fragment', 'review-invalid'].includes(scenario);
      assert.equal(result.goalState.status, done ? 'completed' : 'paused', `${scenario}: ${result.goalState.reason}`);
      assert.equal(result.goalState.autoContinue, true);
      assert.equal(result.goalState.recovering, undefined);
      assert.equal(result.goalState.iteration, 1, scenario);
      assert.equal(recoveries, scenario === 'limit' ? 2 : done || scenario === 'manual-stop' ? 1 : 0, scenario);
      assert.equal(requests, scenario === 'limit' ? 4 : done && scenario !== 'review-invalid' ? 3 : 2, scenario);
      assert.equal(reviews, scenario === 'review-invalid' ? 2 : done ? 1 : 0, scenario);
      assert.equal(reads, mixedBatch ? 2 : 1, scenario);
      assert.equal(readGoalState(session.id).evidence.length, reads, scenario);
      const saved = await loadSession(session.id);
      assert.equal(saved.messages.filter(item => item.role === 'tool').length, reads);
      assert.equal(saved.messages.filter(item => item.model_context_source === 'goal').length, requests - 2);
    } finally {
      await runtime.dispose();
    }
  }
});

test('Goal executes a whole tool call whose stream ends after finish_reason without [DONE]', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-goal-nodone-'));
  const previousDir = process.env.CODEMINI_GLOBAL_DIR;
  const originalFetch = globalThis.fetch;
  process.env.CODEMINI_GLOBAL_DIR = dir;
  t.after(async () => {
    globalThis.fetch = originalFetch;
    closeSqliteDatabasesForTests();
    if (previousDir === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previousDir;
    await fs.rm(dir, { recursive: true, force: true });
  });
  await fs.writeFile(path.join(dir, 'receipt.txt'), 'DONE ONCE');
  const config = {
    sdk: { provider: 'openai-compatible' },
    gateway: { base_url: 'http://127.0.0.1:9/v1', api_key: 'fixture', timeout_ms: 3000 },
    model: { name: 'fixture', reasoning_enabled: false },
    execution: { mode: 'normal', approval_mode: 'full_access', max_steps: 6 },
    sandbox: { enabled: false }, memory: { enabled: false },
  };
  await saveConfig(config);
  for (const autoContinue of [false, true]) {
    const session = await createSession(dir);
    let requests = 0;
    let reads = 0;
    let recoveries = 0;
    const frames = (delta, finish = null) => sse({ choices: [{ index: 0, delta, finish_reason: finish }] });
    const stream = payload => new Response(payload, { headers: { 'content-type': 'text/event-stream' } });
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      const respond = content => Response.json({ choices: [{ message: { content } }] });
      if (!body.stream) {
        if (!body.messages[0].content.startsWith('Independently assess')) return respond('Fixture title');
        const { machineEvidence } = JSON.parse(body.messages.at(-1).content);
        return respond(JSON.stringify({ verdict: 'done', reason: 'Verified',
          checks: [{ criterionId: 'c1', evidenceIds: [machineEvidence[0].evidenceId] }] }));
      }
      if (++requests === 1) {
        // Gateway closes right after finish_reason: tool_calls and omits data: [DONE].
        return stream(frames({ tool_calls: [{ index: 0, id: 'read-nodone', type: 'function',
          function: { name: 'read', arguments: '{"path":"receipt.txt"}' } }] }, 'tool_calls'));
      }
      return stream(frames({ content: 'Verified with the receipt.' }, 'stop'));
    };
    const runtime = await createChatRuntime({ config, session, workspaceRoot: dir, systemPrompt: 'Fixture.' });
    try {
      const result = await runtime.submitMessage({
        goalState: { objective: 'Verify the saved result', roundLimit: 3, autoContinue },
      }, event => {
        if (event.type === 'goal:state' && event.goalState.recovering) recoveries++;
        if (event.type === 'tool:start' && event.name === 'read') reads++;
      });
      assert.equal(result.goalState.status, 'completed', `auto=${autoContinue}: ${result.goalState.reason}`);
      assert.equal(result.goalState.iteration, 1, `auto=${autoContinue}`);
      assert.equal(reads, 1, `auto=${autoContinue}`);
      assert.equal(recoveries, 0, `auto=${autoContinue}`);
    } finally {
      await runtime.dispose();
    }
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { normalizeTaskSchedule, nextTaskTime } from '../src/core/task-schedule.js';
import { closeSqliteDatabasesForTests, getGlobalDatabase } from '../src/core/sqlite-database.js';
import {
  saveScheduledTask, listScheduledTasks, getScheduledTask, queueScheduledTask, claimScheduledRun,
  listScheduledRuns, deleteScheduledTask, acquireScheduledWorker, recoverScheduledRuns,
  finishScheduledRun, releaseScheduledWorker, scheduledWorkerStatus, bindScheduledSession, isScheduledSessionActive,
  getScheduledSessionInfo, markScheduledSessionContinued,
  getScheduledChangeState,
} from '../src/core/scheduled-task-store.js';
import { registerScheduledTaskRoutes } from '../codemini-web/lib/scheduled-task-api.js';
import { buildRuntimeStateSnapshot } from '../src/core/chat-runtime.js';
import { executeScheduledRun } from '../src/core/scheduled-worker.js';
import { readGoalState } from '../src/core/goal-mode.js';
import { saveConfig } from '../src/core/config-store.js';
import { loadUiTranscriptFromSqlite } from '../src/core/session-sqlite-store.js';
import { createSession, saveSession } from '../src/core/session-store.js';
import { getSessionSidebarSnapshot } from '../codemini-web/lib/session-pages.js';

async function isolated(t) {
  closeSqliteDatabasesForTests();
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'scheduled-tasks-'));
  process.env.CODEMINI_GLOBAL_DIR = directory;
  t.after(async () => {
    closeSqliteDatabasesForTests();
    if (previous === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous;
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 8 });
  });
  return directory;
}
const clock = Date.parse('2026-10-31T00:00:00Z');
const taskInput = projectDir => ({ name: 'Daily review', prompt: 'Review recent changes.', mode: 'normal', projectDir,
  schedule: { type: 'interval', minutes: 10 } });

test('scheduler revisions ignore chat writes and heartbeats; empty running sessions appear immediately', async t => {
  const directory = await isolated(t);
  const task = saveScheduledTask(taskInput(directory), '', clock);
  const initial = getScheduledChangeState(clock);
  const session = await createSession(directory);
  await saveSession(session);
  assert.deepEqual(getScheduledChangeState(clock), initial);
  queueScheduledTask(task.id, clock);
  acquireScheduledWorker('worker', 1, clock);
  const run = claimScheduledRun('worker', clock);
  const claimed = getScheduledChangeState(clock);
  assert.equal(claimed.sessionRevision, initial.sessionRevision);
  bindScheduledSession(run.id, session.id);
  const bound = getScheduledChangeState(clock);
  assert.ok(bound.sessionRevision > claimed.sessionRevision);
  const sidebar = getSessionSidebarSnapshot([directory]);
  assert.equal(sidebar.sessions.find(entry => entry.id === session.id).scheduledStatus, 'running');
  acquireScheduledWorker('worker', 1, clock + 1000);
  assert.deepEqual(getScheduledChangeState(clock + 1000), bound);
  finishScheduledRun(run.id, 'needs_attention', 'Needs approval', clock + 2000);
  const paused = getScheduledChangeState(clock + 2000);
  assert.ok(paused.sessionRevision > bound.sessionRevision);
  // A task that pauses before writing its first message must not disappear or
  // leave a stale running row in the browser's merged sidebar.
  assert.equal(getSessionSidebarSnapshot([directory]).sessions.find(entry => entry.id === session.id).scheduledStatus, 'needs_attention');
  session.messages.push({ role: 'user', content: 'task prompt' });
  await saveSession(session);
  assert.deepEqual(getScheduledChangeState(clock + 2000), paused);
  assert.equal(getSessionSidebarSnapshot([directory]).sessions.find(entry => entry.id === session.id).scheduledStatus, 'needs_attention');
  releaseScheduledWorker('worker');
  assert.equal(getScheduledChangeState(clock + 2000).workerRunning, false);
});

test('approval modes survive edits, reopen and queued snapshots; attention hands off to chat', async t => {
  const directory = await isolated(t);
  const task = saveScheduledTask({ ...taskInput(directory), approvalMode: 'review' }, '', clock);
  const queued = queueScheduledTask(task.id, clock);
  saveScheduledTask({ approvalMode: 'full_access' }, task.id, clock);
  assert.equal(queued.task.approvalMode, 'review');
  assert.throws(() => saveScheduledTask({ approvalMode: 'invalid' }, task.id, clock), /approval mode/);
  closeSqliteDatabasesForTests();
  assert.equal(getScheduledTask(task.id).approvalMode, 'full_access');
  acquireScheduledWorker('worker', 1, clock);
  const run = claimScheduledRun('worker', clock);
  bindScheduledSession(run.id, 'scheduled-session');
  finishScheduledRun(run.id, 'needs_attention', 'This task needs tool approval.', clock + 1000);
  assert.equal(getScheduledSessionInfo('scheduled-session').task.approvalMode, 'review');
  const state = buildRuntimeStateSnapshot({ currentSession: { id: 'scheduled-session', messages: [] }, config: { execution: {} } });
  assert.match(state.scheduledAttention.reason, /tool approval/);
  markScheduledSessionContinued('scheduled-session');
  assert.equal(getScheduledSessionInfo('scheduled-session').status, 'continued');
  assert.equal(buildRuntimeStateSnapshot({ currentSession: { id: 'scheduled-session', messages: [] }, config: { execution: {} } }).scheduledAttention, null);
});

test('scheduled and manual runs start independent goals, record cards and require verification', { timeout: 30000 }, async t => {
  const directory = await isolated(t);
  const previousFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = previousFetch; });
  await saveConfig({
    gateway: { base_url: 'http://127.0.0.1:9/v1', api_key: 'fixture', max_retries: 0 },
    sdk: { provider: 'openai-compatible' }, model: { name: 'main', fast_name: 'lite', reasoning_enabled: false },
    execution: { mode: 'normal', approval_mode: 'review', max_steps: 5 },
    sandbox: { enabled: false }, memory: { enabled: false },
  });
  await fs.writeFile(path.join(directory, 'result.txt'), 'verified fixture');
  const verdicts = ['continue', 'done', 'continue', 'continue', 'blocked', 'unreachable'];
  const checks = [];
  let turns = 0;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (!body.stream) {
      let content = 'Fixture';
      if (body.messages[0].content.startsWith('Independently assess')) {
        const payload = JSON.parse(body.messages[1].content);
        checks.push({ model: body.model, ...payload });
        content = JSON.stringify({
          verdict: verdicts.shift(), reason: 'Fixture check',
          checks: [{
            criterionId: payload.criteria[0].id,
            evidenceIds: payload.machineEvidence.filter(item => item.status === 'done' && item.tool === 'read').map(item => item.evidenceId),
          }],
        });
      }
      return Response.json({ choices: [{ message: { content } }] });
    }
    const read = ++turns % 2 === 1;
    const tool = verdicts.length ? { name: 'read', arguments: JSON.stringify({ path: 'result.txt' }) }
      : { name: 'request_user_input', arguments: JSON.stringify({ questions: [{ id: 'file', question: 'Which file?' }] }) };
    const delta = read ? { tool_calls: [{ index: 0, id: 'tool-' + turns, type: 'function', function: tool }] } : { content: 'Read result.' };
    const choices = [{ index: 0, delta, finish_reason: read ? 'tool_calls' : 'stop' }];
    return new Response(`data: ${JSON.stringify({ choices })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  };
  const goalOptions = { criteria: 'Find the fixture', constraints: 'Read only', roundLimit: 2 };
  const task = saveScheduledTask({ ...taskInput(directory), prompt: 'Read result.txt', approvalMode: 'review', goalOptions }, '', clock);
  const due = Date.parse(task.nextRunAt);
  acquireScheduledWorker('worker', process.pid, due);
  const sessions = new Set();
  const goals = new Set();
  for (const [expected, status, iteration] of [
    ['completed', 'completed', 2], ['exhausted', 'needs_attention', 2],
    ['paused', 'needs_attention', 1], ['failed', 'failed', 1],
  ]) {
    if (sessions.size) queueScheduledTask(task.id, due);
    const run = claimScheduledRun('worker', due);
    assert.equal(run.trigger, sessions.size ? 'manual' : 'scheduled');
    await executeScheduledRun(run);
    const saved = listScheduledRuns(task.id).find(item => item.id === run.id);
    assert.equal(saved.status, status, saved.error);
    const state = readGoalState(saved.sessionId);
    assert.equal(state.status, expected, state.reason);
    assert.equal(state.iteration, iteration);
    assert.equal(state.iterationLimit, 2);
    const card = loadUiTranscriptFromSqlite(saved.sessionId).find(message => message.goalState);
    assert.equal(card.goalState.id, state.id);
    assert.equal(card.goalState.status, expected);
    assert.equal(card.goalState.objective, task.prompt);
    sessions.add(saved.sessionId);
    goals.add(state.id);
  }
  assert.equal(sessions.size, 4);
  assert.equal(goals.size, 4);
  assert.equal(checks.length, 6);
  assert.ok(checks.every(check => check.model === 'lite' && check.criteria.length === 1 && check.criteria[0].text === goalOptions.criteria &&
    check.constraints === goalOptions.constraints && check.machineEvidence.length > 0));

  // A second scheduled occurrence must not resume any of the paused sessions.
  const next = Date.parse(getScheduledTask(task.id).nextRunAt);
  acquireScheduledWorker('worker', process.pid, next);
  const pending = claimScheduledRun('worker', next);
  await executeScheduledRun(pending);
  const needsInput = listScheduledRuns(task.id).find(item => item.id === pending.id);
  assert.equal(needsInput.status, 'needs_attention');
  assert.match(needsInput.error, /needs your input/);
  const pausedCard = loadUiTranscriptFromSqlite(needsInput.sessionId).find(message => message.goalState).goalState;
  assert.equal(pausedCard.retryAcceptance, true);
  assert.match(pausedCard.permissionBlock, /needs your input/);
  assert.match(pausedCard.reason, /no usable acceptance result|未返回有效的验收结果/);
  assert.equal(needsInput.error, [pausedCard.permissionBlock, pausedCard.reason].join('\n'));
  assert.ok(!sessions.has(needsInput.sessionId));
  assert.equal(readGoalState(needsInput.sessionId).status, 'paused');
  assert.equal(readGoalState(needsInput.sessionId).iteration, 1);
});

test('schema 22 tasks default to ordinary prompts and goal options survive edits and run snapshots', async t => {
  const directory = await isolated(t);
  const task = saveScheduledTask(taskInput(directory), '', clock);
  getGlobalDatabase().exec("ALTER TABLE scheduled_tasks DROP COLUMN goal_options_json; UPDATE schema_meta SET value='22' WHERE key='schema_version'");
  closeSqliteDatabasesForTests();
  assert.equal(getScheduledTask(task.id).goalOptions, null);
  const options = { criteria: 'Check output', constraints: 'Read only', roundLimit: null };
  saveScheduledTask({ goalOptions: options }, task.id, clock);
  closeSqliteDatabasesForTests();
  assert.deepEqual(saveScheduledTask({ enabled: false }, task.id, clock).goalOptions, options);
  queueScheduledTask(task.id, clock);
  assert.equal(saveScheduledTask({ goalOptions: {} }, task.id, clock).goalOptions.roundLimit, 20);
  for (const goalOptions of [false, [], { criteria: 2 }, { constraints: 'x'.repeat(2001) },
    { roundLimit: 0 }, { roundLimit: -1 }, { roundLimit: 1.5 }, { roundLimit: '5' }]) {
    assert.throws(() => saveScheduledTask({ goalOptions }, task.id, clock), /goal/i);
  }
  assert.throws(() => saveScheduledTask({ prompt: 'x'.repeat(4001) }, task.id, clock), /4000/);
  assert.equal(saveScheduledTask({ goalOptions: null, prompt: 'x'.repeat(4001) }, task.id, clock).goalOptions, null);
  acquireScheduledWorker('worker', 1, clock);
  assert.deepEqual(claimScheduledRun('worker', clock).task.goalOptions, options);
});

test('schema 20 tasks migrate without silently replacing the existing global approval policy', async t => {
  const directory = await isolated(t);
  const task = saveScheduledTask(taskInput(directory), '', clock);
  getGlobalDatabase().exec("ALTER TABLE scheduled_tasks DROP COLUMN approval_mode; UPDATE schema_meta SET value='20' WHERE key='schema_version'");
  closeSqliteDatabasesForTests();
  assert.equal(getScheduledTask(task.id).approvalMode, '');
  saveScheduledTask({ enabled: false }, task.id, clock);
  assert.equal(getScheduledTask(task.id).approvalMode, '');
  assert.equal(queueScheduledTask(task.id, clock).task.approvalMode, '');
});

test('task API generates emoji titles for new prompts and preserves titles on schedule-only edits', async t => {
  const directory = await isolated(t);
  const handlers = new Map();
  const routes = Object.fromEntries(['get', 'post', 'put', 'delete'].map(method => [method, (path, handler) => handlers.set(`${method} ${path}`, handler)]));
  const generated = [];
  let response;
  registerScheduledTaskRoutes({ routes, nodeRoute: fn => fn, readBody: req => req.body,
    jsonResponse: (_res, data, status) => { response = { data, status }; }, generalDir: directory,
    startWorker: async () => ({ running: false }), generateTitle: async ({ userText }) => { generated.push(userText); return '📷 最新照片'; } });
  const input = { ...taskInput(directory), enabled: false, approvalMode: 'review', goalOptions: { roundLimit: 4 } };
  delete input.name;
  await handlers.get('post /api/scheduled-tasks')({ body: input }, {}, new URL('http://local/api/scheduled-tasks'));
  assert.equal(response.status, 201);
  const task = response.data.task;
  assert.equal(task.name, '📷 最新照片');
  assert.equal(task.approvalMode, 'review');
  await handlers.get('put /api/scheduled-tasks/:id')({ body: { enabled: false } }, {}, new URL(`http://local/api/scheduled-tasks/${task.id}`));
  assert.equal(response.data.task.name, task.name);
  assert.equal(response.data.task.goalOptions.roundLimit, 4);
  assert.deepEqual(generated, [task.prompt]);
  await handlers.get('put /api/scheduled-tasks/:id')({ body: { prompt: 'A different task' } }, {}, new URL(`http://local/api/scheduled-tasks/${task.id}`));
  assert.equal(generated.length, 2);
});

test('schedules validate intervals, explicit one-time offsets and timezone names', () => {
  for (const schedule of [{ type: 'cron' }, { type: 'interval', minutes: 0 }, { type: 'interval', minutes: 1.5 },
    { type: 'once', at: '2026-11-01T09:00' }, { type: 'daily', time: '25:00', timeZone: 'UTC' },
    { type: 'daily', time: '09:00', timeZone: 'invalid' }, { type: 'weekly', time: '09:00', timeZone: 'UTC', days: [] }]) {
    assert.throws(() => normalizeTaskSchedule(schedule));
  }
  assert.equal(normalizeTaskSchedule({ type: 'once', at: '2026-11-01T09:00:00+08:00' }).at, '2026-11-01T01:00:00.000Z');
});

test('daily and weekly occurrences follow their timezone and skip the current minute', () => {
  const daily = normalizeTaskSchedule({ type: 'daily', time: '09:00', timeZone: 'Asia/Shanghai' });
  assert.equal(nextTaskTime(daily, clock), '2026-10-31T01:00:00.000Z');
  assert.equal(nextTaskTime(daily, Date.parse('2026-10-31T01:00:00Z')), '2026-11-01T01:00:00.000Z');
  const weekly = normalizeTaskSchedule({ type: 'weekly', time: '09:00', timeZone: 'Asia/Shanghai', days: [1, 1, 5] });
  assert.deepEqual(weekly.days, [1, 5]);
  assert.equal(nextTaskTime(weekly, clock), '2026-11-02T01:00:00.000Z');
});

test('DST gaps skip the missing wall time and folds do not duplicate a claimed date', () => {
  const gap = normalizeTaskSchedule({ type: 'daily', time: '02:30', timeZone: 'America/New_York' });
  assert.equal(nextTaskTime(gap, Date.parse('2026-03-08T05:00:00Z')), '2026-03-09T06:30:00.000Z');
  const fold = normalizeTaskSchedule({ type: 'daily', time: '01:30', timeZone: 'America/New_York' });
  const first = nextTaskTime(fold, Date.parse('2026-11-01T04:00:00Z'));
  assert.equal(first, '2026-11-01T05:30:00.000Z');
  assert.equal(nextTaskTime(fold, Date.parse(first) + 1000, first), '2026-11-02T06:30:00.000Z');
});

test('saved tasks survive database reopen, preserve pause, and validate partial edits', async t => {
  const directory = await isolated(t);
  const task = saveScheduledTask(taskInput(directory), '', clock);
  closeSqliteDatabasesForTests();
  assert.equal(getScheduledTask(task.id).prompt, task.prompt);
  assert.equal(listScheduledTasks().length, 1);
  assert.equal(getGlobalDatabase().prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get().value, '23');
  saveScheduledTask({ enabled: false }, task.id, clock + 1000);
  assert.equal(getScheduledTask(task.id).nextRunAt, null);
  saveScheduledTask({ name: 'Renamed' }, task.id, clock + 2000);
  assert.equal(getScheduledTask(task.id).enabled, false);
  assert.throws(() => saveScheduledTask({ projectDir: 'relative' }, task.id, clock));
});

test('worker lease and transactional claims prevent duplicate or overlapping runs', async t => {
  const directory = await isolated(t);
  const task = saveScheduledTask(taskInput(directory), '', clock);
  assert.equal(acquireScheduledWorker('first', 1, clock, 1000), true);
  assert.equal(acquireScheduledWorker('second', 2, clock, 1000), false);
  assert.equal(scheduledWorkerStatus(clock).running, true);
  assert.equal(claimScheduledRun('second', clock + 600000), null);
  acquireScheduledWorker('first', 1, clock + 600000);
  const run = claimScheduledRun('first', clock + 600000);
  assert.equal(run.taskId, task.id);
  assert.equal(claimScheduledRun('first', clock + 600001), null);
  assert.throws(() => queueScheduledTask(task.id, clock + 600001), /already/);
  bindScheduledSession(run.id, 'session-a');
  assert.equal(isScheduledSessionActive('session-a'), true);
  assert.throws(() => deleteScheduledTask(task.id), /active run/);
  finishScheduledRun(run.id, 'completed', '', clock + 600100);
  assert.equal(isScheduledSessionActive('session-a'), false);
  assert.equal(listScheduledRuns(task.id)[0].status, 'completed');
  deleteScheduledTask(task.id);
  assert.equal(listScheduledRuns(task.id).length, 0);
});

test('missed repetitions coalesce into one run and once tasks disable after claim', async t => {
  const directory = await isolated(t);
  const repeated = saveScheduledTask(taskInput(directory), '', clock);
  const once = saveScheduledTask({ ...taskInput(directory), schedule: { type: 'once', at: new Date(clock + 5000).toISOString() } }, '', clock);
  const wake = clock + 86400000;
  acquireScheduledWorker('worker', 1, wake);
  const first = claimScheduledRun('worker', wake);
  assert.equal(first.taskId, once.id);
  assert.equal(getScheduledTask(once.id).enabled, false);
  finishScheduledRun(first.id, 'completed', '', wake);
  const second = claimScheduledRun('worker', wake);
  assert.equal(second.taskId, repeated.id);
  assert.equal(getScheduledTask(repeated.id).nextRunAt, new Date(wake + 600000).toISOString());
  finishScheduledRun(second.id, 'completed', '', wake);
  assert.equal(claimScheduledRun('worker', wake + 1), null);
});

test('manual runs keep the planned time and task snapshots isolate later edits', async t => {
  const directory = await isolated(t);
  const task = saveScheduledTask(taskInput(directory), '', clock);
  const queued = queueScheduledTask(task.id, clock);
  saveScheduledTask({ prompt: 'A new prompt' }, task.id, clock + 1000);
  acquireScheduledWorker('worker', 1, clock + 1000);
  const run = claimScheduledRun('worker', clock + 1000);
  assert.equal(run.id, queued.id);
  assert.equal(run.task.prompt, 'Review recent changes.');
  assert.equal(getScheduledTask(task.id).nextRunAt, task.nextRunAt);
});

test('a replacement worker marks orphaned executions interrupted without replaying them', async t => {
  const directory = await isolated(t);
  const task = saveScheduledTask(taskInput(directory), '', clock);
  queueScheduledTask(task.id, clock);
  acquireScheduledWorker('old', 1, clock, 1000);
  claimScheduledRun('old', clock);
  assert.equal(acquireScheduledWorker('new', 2, clock + 1001), true);
  recoverScheduledRuns('new', clock + 1001);
  assert.equal(listScheduledRuns()[0].status, 'interrupted');
  assert.equal(claimScheduledRun('new', clock + 1001), null);
  releaseScheduledWorker('old');
  assert.equal(scheduledWorkerStatus(clock + 1001).running, true);
});

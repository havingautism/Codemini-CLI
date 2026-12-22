import { resolveProfileConfig } from './model-profiles.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { loadConfig } from './config-store.js';
import { createSession, saveSession } from './session-store.js';
import { createChatRuntime } from './chat-runtime.js';
import { hasFollowUpEvidence } from './goal-mode.js';
import { buildDefaultSystemPrompt } from './default-system-prompt.js';
import { getBaseConfigDir } from './paths.js';
import { closeSqliteDatabasesForTests } from './sqlite-database.js';
import {
  acquireScheduledWorker, bindScheduledSession, claimScheduledRun, finishScheduledRun,
  recoverScheduledRuns, releaseScheduledWorker, releaseScheduledWorkerIfIdle,
} from './scheduled-task-store.js';

async function submitScheduledGoal(runtime, task, observe) {
  // Persist the normal goal card and all rounds before releasing the session to Web.
  const { RuntimeBridge } = await import('../../codemini-web/lib/runtime-bridge.js');
  const done = Promise.withResolvers();
  const bridge = new RuntimeBridge(runtime, {
    interactive: false,
    onEvent(event) {
      observe(event);
      if (event.type === 'submit:done') done.resolve(event.result);
    },
  });
  try {
    const submission = bridge.handleSubmitMessage({ goalState: { ...task.goalOptions, objective: task.prompt } });
    if (!submission.accepted) throw new Error(submission.message);
    return await done.promise;
  } finally {
    await bridge.flushUiTranscript();
  }
}

export async function executeScheduledRun(run, { onRuntime = () => {}, isInterrupted = () => false } = {}) {
  let runtime;
  let attention = '';
  try {
    const root = run.task.projectDir;
    if (!(await fs.stat(root)).isDirectory()) throw new Error('Project directory is unavailable.');
    const loaded = resolveProfileConfig(await loadConfig());
    // This copy is local to the task. Never call setExecutionMode, which saves
    // a global preference and would change the user's interactive sessions.
    const config = { ...loaded, execution: { ...loaded.execution, mode: run.task.mode, approval_mode: run.task.approvalMode || loaded.execution?.approval_mode || 'auto' } };
    const session = await createSession(root);
    session.title = run.task.name;
    session.mode = run.task.mode;
    await saveSession(session);
    bindScheduledSession(run.id, session.id);
    runtime = await createChatRuntime({
      session, config, model: config.model?.name, workspaceRoot: root, scheduledWorker: true,
      systemPrompt: await buildDefaultSystemPrompt(config, { workspaceRoot: root }),
    });
    onRuntime(runtime);
    runtime.setRequestUserInput(async () => {
      attention = 'This task needs your input. Open the session and continue interactively.';
      runtime.abort({ continueInPlace: true });
      return { status: 'cancelled', answers: {} };
    });
    let permissionReason = '';
    const observe = event => {
      if (event?.permissionReason) permissionReason = event.permissionReason;
      if (event?.type === 'checkpoint') attention ||= 'This task reached a checkpoint. Open the session and continue interactively.';
    };
    const result = run.task.goalOptions
      ? await submitScheduledGoal(runtime, run.task, observe)
      : await runtime.submitMessage({ text: run.task.prompt }, observe);
    const state = runtime.getRuntimeState();
    if (!attention && (state.pendingSpecApproval || state.pendingReflectSkill)) attention = 'This task needs approval of its draft. Open the session and review it.';
    if (run.task.goalOptions) {
      const goalState = result?.goalState;
      if (isInterrupted()) finishScheduledRun(run.id, 'interrupted', 'Execution stopped before completion.');
      else if (attention) finishScheduledRun(run.id, 'needs_attention', attention);
      else if (goalState?.status === 'completed') finishScheduledRun(run.id, 'completed');
      else if (goalState?.status === 'exhausted') finishScheduledRun(run.id, 'needs_attention', 'Goal round limit reached.');
      else if (goalState?.status === 'paused') {
        // A pending check can coexist with a blocker that needs human input.
        const detail = [goalState.permissionBlock, goalState.reason].filter(Boolean).join('\n');
        finishScheduledRun(run.id, 'needs_attention', detail || 'Goal paused.');
      }
      else finishScheduledRun(run.id, 'failed', goalState?.reason || result?.text || 'Goal execution failed.');
      return;
    }
    if (permissionReason && (result?.type !== 'assistant' || !hasFollowUpEvidence(session.messages))) {
      attention = permissionReason;
    }
    finishScheduledRun(run.id, isInterrupted() ? 'interrupted' : attention ? 'needs_attention' : result?.aborted ? 'interrupted' : result?.type === 'error' ? 'failed' : 'completed', attention || (result?.type === 'error' ? result.text : result?.aborted ? 'Execution stopped before completion.' : ''));
  } catch (error) {
    finishScheduledRun(run.id, isInterrupted() ? 'interrupted' : attention ? 'needs_attention' : 'failed', attention || error?.message || String(error));
  } finally {
    onRuntime(null);
    await runtime?.dispose().catch(error => console.error('Scheduled runtime cleanup:', error?.message || String(error)));
  }
}

export async function runScheduledWorker({ pollMs = 2000, heartbeatMs = 10000 } = {}) {
  const owner = randomUUID();
  if (!acquireScheduledWorker(owner, process.pid)) return;
  let stopped = false;
  let runtime = null;
  const stop = () => { stopped = true; runtime?.abort({ continueInPlace: true }); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const heartbeat = setInterval(() => {
    try { if (!acquireScheduledWorker(owner, process.pid)) stop(); } catch { stop(); }
  }, heartbeatMs);
  try {
    recoverScheduledRuns(owner);
    while (!stopped) {
      const run = claimScheduledRun(owner);
      if (run) {
        await executeScheduledRun(run, { onRuntime: next => { runtime = next; }, isInterrupted: () => stopped });
      } else {
        if (releaseScheduledWorkerIfIdle(owner)) break;
        await new Promise(resolve => setTimeout(resolve, pollMs));
      }
    }
  } finally {
    clearInterval(heartbeat);
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
    releaseScheduledWorker(owner);
  }
}

const direct = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (direct) {
  // Make the general workspace available even when the Web server is absent.
  await fs.mkdir(path.join(getBaseConfigDir(), 'workspace'), { recursive: true });
  try { await runScheduledWorker(); }
  catch (error) { console.error(new Date().toISOString(), error?.message || String(error)); process.exitCode = 1; }
  finally { closeSqliteDatabasesForTests(); }
}

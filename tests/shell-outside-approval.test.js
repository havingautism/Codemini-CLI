import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runAgentLoop } from '../src/core/agent-loop.js';
import { getBuiltinTools, hasRunCommandSafeModeApproval, markRunCommandSafeModeApproved } from '../src/core/tools.js';
import { closeSqliteDatabasesForTests } from '../src/core/sqlite-database.js';

const POSIX_ONLY = { skip: process.platform === 'win32' };

async function fixture(t) {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-outside-shell-'));
  const previousGlobalDir = process.env.CODEMINI_GLOBAL_DIR;
  process.env.CODEMINI_GLOBAL_DIR = parent;
  const project = path.join(parent, 'project');
  const outside = path.join(parent, 'tools-outside');
  await fs.mkdir(project);
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, 'marker.txt'), 'outside-ok');
  const config = {
    memory: { enabled: false },
    shell: { default: 'bash', timeout_ms: 20000 },
    runtime: {},
    sandbox: { enabled: false },
    policy: {
      safe_mode: true, allow_dangerous_commands: false, allowed_paths: [], command_allowlist: [],
      blocked_commands: [], blocked_path_patterns: [], blocked_command_patterns: ['rm -rf /'],
    },
  };
  const tools = getBuiltinTools({ workspaceRoot: project, config, sessionId: 'outside-shell-test' });
  t.after(async () => {
    await tools.dispose?.();
    closeSqliteDatabasesForTests(parent);
    if (previousGlobalDir === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previousGlobalDir;
    await fs.rm(parent, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  });
  return { project, outside, config, tools };
}

function loop({ project, config, tools }, commands, options = {}) {
  let index = 0;
  const outputs = [];
  const result = runAgentLoop({
    systemPrompt: 'test',
    userPrompt: 'run',
    model: 'test-model',
    workspaceRoot: project,
    config,
    skipAnalysisNudge: true,
    toolHandlers: Object.fromEntries(Object.entries(tools.handlers).map(([name, fn]) => [name, Object.assign(async (...args) => {
      const out = await fn(...args);
      outputs.push(out);
      return out;
    }, fn)])),
    requestCompletion: async () => (index < commands.length
      ? { toolCalls: [{ id: `call-${index}`, name: 'Bash', arguments: JSON.stringify({ command: commands[index++] }), argumentsComplete: true }] }
      : { text: 'done', toolCalls: [] }),
    ...options,
  });
  return { result, outputs };
}

function toolMessages(result) {
  return result.messages.filter((message) => message.role === 'tool').map((message) => String(message.content));
}

test('review: an outside path asks the normal approval card with a clear reason, approve runs it', POSIX_ONLY, async (t) => {
  const ctx = await fixture(t);
  const requests = [];
  const { result, outputs } = loop(ctx, [`ls ${ctx.outside}`], {
    approvalMode: 'review',
    requestToolApproval: async (request) => { requests.push(request); return { approved: true }; },
    evaluateCommand: async () => assert.fail('review mode has no LLM reviewer'),
  });
  assert.equal((await result).text, 'done');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].approvalDetails.permission.effect, 'ask');
  assert.match(requests[0].approvalDetails.policyBlock.reason, new RegExp(`访问工作区外路径: ${ctx.outside.replace(/[/\\.]/g, '\\$&')}`));
  assert.match(JSON.stringify(outputs), /marker\.txt/, 'the second safe-mode check honours the approval');
});

test('review: denying returns feedback to the model and never runs the command', POSIX_ONLY, async (t) => {
  const ctx = await fixture(t);
  const { result, outputs } = loop(ctx, [`ls ${ctx.outside}`], {
    approvalMode: 'review',
    requestToolApproval: async () => ({ approved: false, reason: 'not that folder' }),
  });
  const done = await result;
  assert.equal(outputs.length, 0);
  assert.match(toolMessages(done).join('\n'), /not that folder/);
});

test('review: always-allow remembers the path subtree so the next command does not ask', POSIX_ONLY, async (t) => {
  const ctx = await fixture(t);
  const saved = [];
  let asks = 0;
  const { result, outputs } = loop(ctx, [`ls ${ctx.outside}`, `cat ${ctx.outside}/marker.txt`], {
    approvalMode: 'review',
    persistAlwaysAllow: async (rules) => { saved.push(...rules); },
    requestToolApproval: async () => { asks += 1; return { approved: true, always: true }; },
  });
  await result;
  assert.equal(outputs.length, 2);
  assert.ok(saved.some((rule) => rule.action === 'external_directory' && rule.resource === `${ctx.outside}/*`), JSON.stringify(saved));
  assert.equal(asks, 1, 'the saved external_directory rule covers the second command (read-only `cat` is allowed by the shell rules)');
});

test('auto: an outside path goes to the auto reviewer, low risk runs without a prompt', POSIX_ONLY, async (t) => {
  const ctx = await fixture(t);
  let reviews = 0;
  const { result, outputs } = loop(ctx, [`ls ${ctx.outside}`], {
    approvalMode: 'auto',
    evaluateCommand: async () => { reviews += 1; return { risk: 'low', recommendation: 'allow', failed: false }; },
    requestToolApproval: async () => assert.fail('a low-risk verdict needs no prompt'),
  });
  await result;
  assert.equal(reviews, 1);
  assert.equal(outputs.length, 1);
});

test('auto + unattended review (goal): a non-low verdict is denied with feedback, no prompt', POSIX_ONLY, async (t) => {
  const ctx = await fixture(t);
  const { result, outputs } = loop(ctx, [`ls ${ctx.outside}`], {
    approvalMode: 'auto',
    unattendedCommandReview: true,
    evaluateCommand: async () => ({ risk: 'medium', recommendation: 'review', failed: false, description: 'reads outside the project' }),
    requestToolApproval: async () => assert.fail('unattended review must not prompt'),
  });
  const done = await result;
  assert.equal(outputs.length, 0);
  assert.match(toolMessages(done).join('\n'), /reads outside the project|command review|review/i);
});

test('protected system paths and dangerous patterns stay hard blocks in review mode', POSIX_ONLY, async (t) => {
  const ctx = await fixture(t);
  const { result, outputs } = loop(ctx, ['cat /etc/passwd', 'rm -rf /'], {
    approvalMode: 'review',
    requestToolApproval: async () => assert.fail('hard blocks never reach the approval card'),
  });
  const done = await result;
  assert.equal(outputs.length, 0);
  const text = toolMessages(done).join('\n');
  assert.match(text, /blocked protected system path/);
  assert.match(text, /dangerous command pattern/);
});

test('run tool: an unapproved outside path is still refused, an approved one runs', POSIX_ONLY, async (t) => {
  const ctx = await fixture(t);
  const run = ctx.tools.handlers.Bash;
  const args = { command: `ls ${ctx.outside}` };
  await assert.rejects(() => run(args, { approvalMode: 'review' }), /blocked by safe mode: absolute path outside/);
  assert.equal(hasRunCommandSafeModeApproval(markRunCommandSafeModeApproved(args)), true);
  const out = await run(markRunCommandSafeModeApproved(args), { approvalMode: 'review' });
  assert.match(JSON.stringify(out), /marker\.txt/);
});

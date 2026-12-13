import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runAgentLoop } from '../src/core/agent-loop.js';
import { getBuiltinTools, markRunCommandSafeModeApproved, markSandboxEscalationApproved } from '../src/core/tools.js';
import { closeSqliteDatabasesForTests } from '../src/core/sqlite-database.js';

const windows = process.platform === 'win32';
const tool = windows ? 'Powershell' : 'Bash';
const list = ({ outside }) => windows ? "Get-ChildItem -LiteralPath '" + outside.replaceAll("'", "''") + "'" : 'ls "' + outside + '"';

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
    shell: { default: windows ? 'powershell' : 'bash', timeout_ms: 20000 },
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
      ? { toolCalls: [{ id: `call-${index}`, name: tool, arguments: JSON.stringify({ command: commands[index++] }), argumentsComplete: true }] }
      : { text: 'done', toolCalls: [] }),
    ...options,
  });
  return { result, outputs };
}

function toolMessages(result) {
  return result.messages.filter((message) => message.role === 'tool').map((message) => String(message.content));
}

test('sandbox off: ordinary cross-directory reads run without prompting or saving a grant', async (t) => {
  const ctx = await fixture(t);
  const calls = [];
  for (const approvalMode of ['review', 'auto', 'full_access']) {
    const { result, outputs } = loop(ctx, [list(ctx)], {
      approvalMode,
      evaluateCommand: async () => calls.push('model'),
      requestToolApproval: async () => calls.push('human'),
      persistAlwaysAllow: async () => calls.push('grant'),
    });
    await result;
    assert.match(JSON.stringify(outputs), /marker\.txt/);
    assert.deepEqual(calls, []);
  }
});

test('sandbox off: outside paths still respect explicit blocks, even with a saved grant', async (t) => {
  const ctx = await fixture(t);
  ctx.config.permission = { shell: 'allow', external_directory: 'deny' };
  const { result, outputs } = loop(ctx, [list(ctx)], {
    approvalMode: 'auto',
    sessionAllows: [{ action: 'external_directory', resource: '*', effect: 'allow' }],
  });
  assert.match(toolMessages(await result).join('\n'), /Permission denied/);
  assert.equal(outputs.length, 0);
});

test('sandbox off: protected paths and dangerous patterns cannot reach the executor', async (t) => {
  const ctx = await fixture(t);
  const protectedRead = windows ? 'Get-Content C:\\Windows\\win.ini' : 'cat /etc/passwd';
  const fake = { ...ctx, tools: { handlers: { [tool]: async () => ({ ok: true }) } } };
  const { result, outputs } = loop(fake, [protectedRead, 'rm -rf /'], { approvalMode: 'review' });
  const text = toolMessages(await result).join('\n');
  assert.equal(outputs.length, 0);
  assert.match(text, /blocked protected system path/);
  assert.match(text, /dangerous command pattern/);
});

// --- OS sandbox ON: out-of-sandbox paths escalate one command ---------------
import { __setSandboxProbeTestHooks } from '../src/core/sandbox-probe.js';
import { hasSandboxEscalationApproval } from '../src/core/tools.js';

async function sandboxed(t) {
  __setSandboxProbeTestHooks({ osConfineReady: () => true });
  t.after(() => __setSandboxProbeTestHooks(null));
  const ctx = await fixture(t);
  ctx.config.sandbox = { enabled: true, mode: 'workspace-write', backend: 'os', network: 'allow-all' };
  ctx.config.execution = { approval_mode: 'review' };
  const seen = [];
  const sandboxTools = getBuiltinTools({ workspaceRoot: ctx.project, config: ctx.config, sessionId: 'outside-shell-sandbox' });
  t.after(() => sandboxTools.dispose?.());
  ctx.handlers = { [tool]: Object.assign(async (args, context) => {
    seen.push({
      command: args.command,
      sandbox_permissions: args.sandbox_permissions,
      approved: hasSandboxEscalationApproval(args),
      reason: args._policyBlock?.reason,
    });
    return { ok: true };
  }, { prepareApproval: sandboxTools.handlers[tool].prepareApproval }) };
  ctx.seen = seen;
  return ctx;
}

const sandboxLoop = (ctx, commands, options) => loop({ ...ctx, tools: { handlers: ctx.handlers } }, commands, options);

test('an outside path does not implicitly grant network access or widen the sandbox', async (t) => {
  const ctx = await sandboxed(t);
  ctx.config.sandbox.network = 'none';
  const calls = [];
  const { result } = sandboxLoop(ctx, [list(ctx)], {
    approvalMode: 'auto',
    evaluateCommand: async () => calls.push('model'),
    requestToolApproval: async () => calls.push('human'),
  });
  assert.match(toolMessages(await result).join('\n'), /absolute path outside/);
  assert.deepEqual([...ctx.seen, ...calls], []);
});

test('sandbox on + review: an out-of-sandbox path shows the approval card; approve escalates this one command', async (t) => {
  const ctx = await sandboxed(t);
  const requests = [];
  const { result } = sandboxLoop(ctx, [list(ctx)], {
    approvalMode: 'review',
    requestToolApproval: async (request) => { requests.push(request); return { approved: true }; },
  });
  await result;
  assert.equal(requests.length, 1);
  assert.match(requests[0].approvalDetails.policyBlock.reason, /沙箱外路径/);
  assert.equal(requests[0].approvalDetails.permission.effect, 'ask');
  assert.deepEqual(ctx.seen.map((item) => [item.sandbox_permissions, item.approved]), [['danger-full-access', true]]);
});

test('sandbox on + review: deny gives the model feedback and nothing runs', async (t) => {
  const ctx = await sandboxed(t);
  const { result } = sandboxLoop(ctx, [list(ctx)], {
    approvalMode: 'review',
    requestToolApproval: async () => ({ approved: false, reason: 'keep it in the sandbox' }),
  });
  const done = await result;
  assert.equal(ctx.seen.length, 0);
  assert.match(toolMessages(done).join('\n'), /keep it in the sandbox/);
});

test('sandbox on + auto: the Lite reviewer approves, the single command runs escalated without a prompt', async (t) => {
  const ctx = await sandboxed(t);
  ctx.config.execution = { approval_mode: 'auto' };
  const reviewed = [];
  const { result } = sandboxLoop(ctx, [list(ctx)], {
    approvalMode: 'auto',
    evaluateCommand: async (input) => { reviewed.push(input); return { risk: 'low', recommendation: 'allow', failed: false }; },
    requestToolApproval: async () => assert.fail('an approving reviewer needs no prompt'),
  });
  await result;
  assert.equal(reviewed.length, 1);
  assert.match(String(reviewed[0].capability || ''), /outside the sandbox|沙箱外/);
  assert.deepEqual(ctx.seen.map((item) => [item.sandbox_permissions, item.approved]), [['danger-full-access', true]]);
});

test('sandbox on + auto: an explicit reviewer denial stops interactive and unattended execution', async (t) => {
  const ctx = await sandboxed(t);
  ctx.config.execution = { approval_mode: 'auto' };
  const deny = async () => ({ risk: 'high', recommendation: 'deny', failed: false, description: 'writes outside the sandbox' });
  let prompts = 0;
  const interactive = sandboxLoop(ctx, [list(ctx)], {
    approvalMode: 'auto',
    evaluateCommand: deny,
    requestToolApproval: async () => { prompts += 1; return { approved: false, reason: 'no' }; },
  });
  await Promise.resolve(interactive.result);
  assert.equal(ctx.seen.length, 0);

  const unattended = sandboxLoop(ctx, [list(ctx)], {
    approvalMode: 'auto',
    unattendedCommandReview: true,
    evaluateCommand: deny,
    requestToolApproval: async () => assert.fail('unattended review must not prompt'),
  });
  const done = await unattended.result;
  assert.equal(ctx.seen.length, 0);
  assert.match(toolMessages(done).join('\n'), /writes outside the sandbox|review/i);
  assert.equal(prompts, 0);
});

test('sandbox on: protected system paths are never reviewed or escalated', async (t) => {
  const ctx = await sandboxed(t);
  ctx.config.execution = { approval_mode: 'auto' };
  const { result } = sandboxLoop(ctx, [windows ? 'Get-Content C:\\Windows\\win.ini' : 'cat /etc/passwd'], {
    approvalMode: 'auto',
    evaluateCommand: async () => assert.fail('protected paths must not reach the reviewer'),
    requestToolApproval: async () => assert.fail('protected paths must not prompt'),
  });
  const done = await result;
  assert.equal(ctx.seen.length, 0);
  assert.match(toolMessages(done).join('\n'), /blocked protected system path/);
});

test('sandbox on + no-review stays hard-blocked with a hint (escalation is a settings choice there)', async (t) => {
  const ctx = await sandboxed(t);
  ctx.config.execution = { approval_mode: 'full_access' };
  const { result } = sandboxLoop(ctx, [list(ctx)], { approvalMode: 'full_access' });
  const done = await result;
  assert.equal(ctx.seen.length, 0);
  assert.match(toolMessages(done).join('\n'), /absolute path outside workspace/);
});

test('escalated run reports itself in the tool header', async (t) => {
  const ctx = await fixture(t);
  ctx.config.sandbox = { enabled: false };
  const text = ctx.tools.formatters[tool]({ shell: 'bash', code: 0, stdout: 'ok', stderr: '', sandbox: { wrapped: false, mode: 'danger-full-access', backend: 'host', escalated: true } });
  assert.match(text, /sandbox: escalated \(danger-full-access, this command only\)/);
});

test('sandbox on: an approved escalation really runs the one command on the host and says so', async (t) => {
  const ctx = await sandboxed(t);
  const sandboxTools = getBuiltinTools({ workspaceRoot: ctx.project, config: ctx.config, sessionId: 'outside-shell-real' });
  t.after(() => sandboxTools.dispose?.());
  const base = { command: list(ctx), sandbox_permissions: 'danger-full-access', justification: 'needs a path outside the sandbox' };
  await assert.rejects(() => sandboxTools.handlers[tool](markSandboxEscalationApproved(base), { approvalMode: 'review' }), /absolute path outside/);
  const result = await sandboxTools.handlers[tool](markSandboxEscalationApproved(markRunCommandSafeModeApproved(base)), { approvalMode: 'review' });
  assert.equal(result.sandbox.escalated, true);
  assert.match(result.stdout, /marker\.txt/);
  assert.match(sandboxTools.formatters[tool](result), /sandbox: escalated/);
});

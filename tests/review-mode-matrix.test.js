import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runAgentLoop } from '../src/core/agent-loop.js';
import { resolveToolPermission } from '../src/core/permission/index.js';
import { externalDirectoryGrantRules } from '../src/core/permission/saved.js';
import { evaluateCommandPolicy } from '../src/core/command-policy.js';
import { DEFAULT_BLOCKED_COMMAND_PATTERNS } from '../src/core/shell-profile.js';
import { getBuiltinTools } from '../src/core/tools.js';
import { __setSandboxProbeTestHooks } from '../src/core/sandbox-probe.js';

function completionFor(calls, toolName = 'run') {
  let first = true;
  return async () => {
    if (!first) return { text: 'Finished' };
    first = false;
    return { toolCalls: calls.map((args, index) => ({
      id: `operation-${index}`, name: toolName, arguments: JSON.stringify(args),
    })) };
  };
}

test('only an opted-in No review turn skips built-in command denies and install confirmation', async () => {
  const commands = ['npm install', 'pip install fixture', 'git push', process.platform === 'win32' ? 'Remove-Item fixture' : 'rm fixture'];
  for (const [approvalMode, enabled] of [['review', true], ['auto', true], ['full_access', false], ['full_access', true]]) {
    const dispatched = [];
    const reviews = [];
    await runAgentLoop({
      model: 'fixture', approvalMode, skipAnalysisNudge: true,
      config: { sandbox: { enabled: false }, execution: { approval_mode: 'full_access' },
        policy: { safe_mode: true, no_review_allow_all_commands: enabled } },
      requestCompletion: completionFor(commands.map((command, i) => ({ command, run_in_background: i === 2 }))),
      evaluateCommand: async () => { reviews.push('model'); return { recommendation: 'deny' }; },
      requestToolApproval: async () => { reviews.push('user'); return { approved: false }; },
      toolHandlers: { run: async ({ command }) => { dispatched.push(command); return { ok: true }; } },
    });
    assert.deepEqual(dispatched, approvalMode === 'full_access' && enabled ? commands : []);
    if (approvalMode === 'full_access') assert.deepEqual(reviews, []);
  }
});

test('the real shell handler honors the active No review turn when printing a protected path as text', async () => {
  const windows = process.platform === 'win32';
  const command = windows ? "Write-Output 'C:\\Windows\\codemini-policy-fixture'" : "printf '%s' '/etc/codemini-policy-fixture'";
  const config = {
    sandbox: { enabled: false }, execution: { approval_mode: 'review' }, memory: { enabled: false },
    shell: { default: windows ? 'powershell' : 'bash', timeout_ms: 8000 },
    policy: { safe_mode: true, no_review_allow_all_commands: true },
  };
  assert.equal(evaluateCommandPolicy(command, config).hardDeny, true);
  const tools = getBuiltinTools({ workspaceRoot: process.cwd(), config });
  try {
    const result = await runAgentLoop({
      model: 'fixture', config, approvalMode: 'full_access', skipAnalysisNudge: true,
      toolDefinitions: tools.definitions, toolHandlers: tools.handlers, toolFormatters: tools.formatters,
      requestCompletion: completionFor([{ command }], windows ? 'Powershell' : 'Bash'),
    });
    const output = result.messages.find(message => message.role === 'tool')?.content;
    assert.match(output, /codemini-policy-fixture/);
    assert.doesNotMatch(output, /blocked protected system path/);
  } finally {
    await tools.dispose();
  }
});

test('policy shell denies apply to compound commands in every mode without replacing existing rules', async () => {
  const config = { sandbox: { enabled: false }, policy: { no_review_allow_all_commands: true, shell_denies: ['git push *'] },
    permission: { shell: { '*': 'allow', 'git clean *': 'deny' } } };
  for (const approvalMode of ['review', 'auto', 'full_access']) {
    const calls = [];
    await runAgentLoop({
      model: 'fixture', approvalMode, config, skipAnalysisNudge: true,
      sessionAllows: [{ action: 'shell', resource: '*', effect: 'allow' }],
      requestCompletion: completionFor(['git push', 'git status; git push origin main', 'git clean -f', 'git status'].map(command => ({ command }))),
      evaluateCommand: async () => calls.push('model'),
      requestToolApproval: async () => calls.push('user'),
      toolHandlers: { run: async ({ command }) => calls.push(command) },
      onEvent: e => { if (e.type === 'permission:decision' && !e.executed) calls.push(e.reason); },
    });
    assert.deepEqual(calls.sort(), ['git status', 'permission_denied', 'permission_denied', 'permission_denied']);
  }
  assert.equal(resolveToolPermission({ toolName: 'run', config: { policy: config.policy },
    args: { command: 'git clean -f' } }).effect, 'deny');
});

test('No review command opt-in preserves explicit policy blocks and sandbox boundaries', () => {
  const config = { shell: { default: 'bash' }, sandbox: { enabled: false }, policy: {
    safe_mode: true, no_review_allow_all_commands: true, blocked_commands: ['customtool'],
    blocked_command_patterns: [...DEFAULT_BLOCKED_COMMAND_PATTERNS, 'git archive'], blocked_path_patterns: ['private-dir'],
  } };
  const check = command => evaluateCommandPolicy(command, config, '/project', 'linux', 'full_access');
  assert.equal(check('rm -rf /').allowed, true);
  assert.equal(check('customtool test').hardDeny, true);
  assert.equal(check('git archive HEAD').hardDeny, true);
  config.policy.blocked_command_patterns = ['rm -rf /'];
  assert.equal(check('rm -rf /').hardDeny, true);
  assert.equal(check('cat private-dir/file').hardDeny, true);
  config.sandbox.enabled = true;
  assert.equal(check('cat ../outside.txt').outsideSandbox, true);
});

test('redirects preserve effective denies in both shells and never reach any approver or executor', async () => {
  const config = { sandbox: { enabled: false }, permission: { shell: { '*': 'allow', 'git status *': 'deny' } } };
  const args = { command: 'git status > report.txt' };
  for (const shellName of ['bash', 'powershell']) {
    assert.equal(resolveToolPermission({ toolName: 'run', shellName, config, args }).effect, 'deny');
  }
  for (const approvalMode of ['review', 'auto', 'full_access']) {
    const calls = [];
    await runAgentLoop({
      config, approvalMode, model: 'fixture', skipAnalysisNudge: true,
      requestCompletion: completionFor([args]),
      requestToolApproval: async () => calls.push('human'),
      evaluateCommand: async () => calls.push('reviewer'),
      toolHandlers: { run: async () => calls.push('handler') },
      onEvent: (event) => { if (event.type === 'permission:decision') calls.push(event.reason); },
    });
    assert.deepEqual(calls, ['permission_denied']);
  }
});

test('Linux built-in blocked executables do not match substrings of unrelated utilities', () => {
  const config = { shell: { default: 'bash' }, sandbox: { enabled: false }, policy: { safe_mode: true } };
  const evaluate = (command) => evaluateCommandPolicy(command, config, '/project', 'linux');
  assert.ok(!evaluate('sha256sum example.txt').hardDeny);
  assert.ok(evaluate('su').hardDeny);
  assert.ok(evaluate('rmdir fixture').hardDeny);
  assert.ok(evaluate('mkfs.ext4').hardDeny);
  config.policy.blocked_commands = ['sha256sum'];
  assert.ok(evaluate('sha256sum example.txt').hardDeny);
});

test('patch review distinguishes changes and destinations under the requested file permissions', async (t) => {
  __setSandboxProbeTestHooks({ osConfineReady: () => true });
  t.after(() => __setSandboxProbeTestHooks(null));
  const reviews = [];
  const dispatched = [];
  const patches = ['*** Add File: one.txt\n+fixture', '*** Delete File: two.txt',
    '*** Update File: old.txt\n*** Move to: new.txt\n@@\n-a\n+b'];
  await runAgentLoop({
    config: { sandbox: { enabled: true, mode: 'read-only' } },
    model: 'fixture', approvalMode: 'auto', skipAnalysisNudge: true, userPrompt: 'Add one.txt',
    requestCompletion: completionFor(patches.map((body) => ({
      patch_text: '*** Begin Patch\n' + body + '\n*** End Patch',
      sandbox_permissions: 'workspace-write', justification: 'fixture',
    })), 'apply_patch'),
    evaluateCommand: async (input) => {
      reviews.push(input);
      return { risk: 'low', recommendation: reviews.length === 1 ? 'allow' : 'deny' };
    },
    toolHandlers: { apply_patch: async (args) => { dispatched.push(args.patch_text); return { ok: true }; } },
  });
  assert.equal(reviews.length, 3);
  assert.ok(reviews.every((item) => item.userRequest === 'Add one.txt'
    && /apply_patch file operation.*workspace-write/.test(item.capability)));
  assert.match(reviews[0].command, /add.*one.txt/);
  assert.match(reviews[1].command, /delete.*two.txt/);
  assert.match(reviews[2].command, /move.*old.txt.*new.txt/);
  assert.equal(dispatched.length, 1);
  assert.match(dispatched[0], /one.txt/);
  const denied = resolveToolPermission({
    toolName: 'apply_patch', args: { patch_text: '*** Begin Patch\n*** Delete File: two.txt\n*** End Patch' },
    config: { permission: { edit: 'allow', delete: 'deny' } },
  });
  assert.equal(denied.effect, 'deny');
});

test('project directory grants permit scoped reads without granting writes or widening an active sandbox', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-read-grant-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'project');
  const external = path.join(dir, 'other');
  await Promise.all([fs.mkdir(root), fs.mkdir(external)]);
  const target = path.join(external, 'fixture.txt');
  await fs.writeFile(target, 'read grant fixture');
  const sessionAllows = externalDirectoryGrantRules(external);
  const config = { memory: { enabled: false }, sandbox: { enabled: false }, policy: { allowed_paths: [] } };
  const read = async () => {
    const tools = getBuiltinTools({ workspaceRoot: root, config });
    try {
      const result = await runAgentLoop({
        workspaceRoot: root, model: 'fixture', config, sessionAllows, skipAnalysisNudge: true, approvalMode: 'review',
        requestCompletion: completionFor([{ path: target }], 'read'),
        toolDefinitions: tools.definitions, toolHandlers: tools.handlers, toolFormatters: tools.formatters,
      });
      return result.messages.find((message) => message.role === 'tool').content;
    } finally { await tools.dispose(); }
  };
  assert.match(await read(), /read grant fixture/);
  assert.deepEqual(config.policy.allowed_paths, []);
  config.permission = { read: 'allow', external_directory: 'deny' };
  assert.match(await read(), /Permission denied/);
  delete config.permission;
  config.sandbox.enabled = true;
  assert.doesNotMatch(await read(), /read grant fixture/);
  config.sandbox.enabled = false;
  let dispatched = false;
  await runAgentLoop({
    workspaceRoot: root, model: 'fixture', config, sessionAllows, skipAnalysisNudge: true, approvalMode: 'review',
    requestCompletion: (() => {
      let first = true;
      return async () => {
        if (!first) return { text: 'Finished' };
        first = false;
        return { toolCalls: [
          { id: 'read', name: 'read', arguments: JSON.stringify({ path: target }) },
          { id: 'write', name: 'write', arguments: JSON.stringify({ path: target, content: 'changed' }) },
        ] };
      };
    })(),
    toolHandlers: { read: async () => { dispatched = true; }, write: async () => { dispatched = true; } },
    requestToolApproval: async (request) => {
      assert.equal(request.name, 'write');
      assert.deepEqual(request.approvalDetails.permission.saves, []);
      sessionAllows.length = 0;
      return { approved: false };
    },
  });
  assert.equal(dispatched, false);
  assert.doesNotMatch(await read(), /read grant fixture/);
});

test('all modes run allowed operations and handle ordinary asks through the selected review path', async (t) => {
  __setSandboxProbeTestHooks({ osConfineReady: () => true });
  t.after(() => __setSandboxProbeTestHooks(null));
  for (const approvalMode of ['review', 'auto', 'full_access']) {
    const ran = [];
    const reviews = [];
    const prompts = [];
    await runAgentLoop({
      model: 'fixture', approvalMode, skipAnalysisNudge: true,
      config: { memory: { enabled: false }, sandbox: { mode: 'workspace-write', network: 'none' } },
      requestCompletion: completionFor([{ command: 'git status' }, { command: 'custom-inspect' }]),
      toolHandlers: { run: async ({ command }) => { ran.push(command); return { ok: true }; } },
      evaluateCommand: async ({ command }) => { reviews.push(command); return { risk: 'low', recommendation: 'allow' }; },
      requestToolApproval: async (request) => { prompts.push(request.arguments.command); return { approved: true }; },
    });
    assert.deepEqual(ran, ['git status', 'custom-inspect']);
    assert.deepEqual(prompts, approvalMode === 'review' ? ['custom-inspect'] : []);
    assert.deepEqual(reviews, approvalMode === 'auto' ? ['custom-inspect'] : []);
  }
});

test('sandbox-off shell reads a second project normally and applies explicit external denies', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-two-projects-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = path.join(root, 'first');
  const sibling = path.join(root, 'second');
  await Promise.all([fs.mkdir(project), fs.mkdir(sibling)]);
  const target = path.join(sibling, 'test fixture.txt');
  await fs.writeFile(target, 'cross-project read succeeded');
  const command = process.platform === 'win32'
    ? `Get-Content -LiteralPath '${target.replaceAll("'", "''")}'`
    : `cat -- '${target.replaceAll("'", "'\\''")}'`;
  const denied = [];
  for (const approvalMode of ['review', 'auto', 'full_access']) {
    for (const deny of [false, true]) {
      const config = {
        memory: { enabled: false },
        sandbox: { enabled: false, network: 'none' },
        policy: { safe_mode: true },
        shell: { default: 'bash', timeout_ms: 8000 },
      };
      if (deny) config.permissions = [
        { action: 'shell', effect: 'allow', resource: '*' },
        { action: 'external_directory', effect: 'deny', resource: target },
      ];
      const tools = getBuiltinTools({ workspaceRoot: project, config });
      try {
        const result = await runAgentLoop({
          model: 'fixture', config, approvalMode, skipAnalysisNudge: true, workspaceRoot: project,
          requestCompletion: completionFor([{ command }], process.platform === 'win32' ? 'Powershell' : 'Bash'),
          toolDefinitions: tools.definitions, toolHandlers: tools.handlers, toolFormatters: tools.formatters,
          requestToolApproval: async () => assert.fail('Cross-project path prompted'),
          evaluateCommand: async () => assert.fail('Cross-project path reached model review'),
          onEvent: (event) => { if (event.type === 'permission:decision' && !event.executed) denied.push(event.reason); },
        });
        const content = result.messages.find((message) => message.role === 'tool')?.content;
        assert.match(content, deny ? /Permission denied/ : /cross-project read succeeded/);
      } finally {
        await tools.dispose();
      }
    }
  }
  assert.deepEqual(denied, Array(3).fill('permission_denied'));
});

test('an explicit deny wins over a saved shell grant and a requested sandbox escalation', async (t) => {
  __setSandboxProbeTestHooks({ osConfineReady: () => true });
  t.after(() => __setSandboxProbeTestHooks(null));
  for (const approvalMode of ['review', 'auto', 'full_access']) {
    const events = [];
    await runAgentLoop({
      model: 'fixture', approvalMode, skipAnalysisNudge: true,
      config: { sandbox: { mode: 'read-only' }, permission: { shell: { 'git status *': 'deny' } } },
      sessionAllows: [{ action: 'shell', resource: 'git status *', effect: 'allow' }],
      requestCompletion: completionFor([{ command: 'git status', sandbox_permissions: 'workspace-write', justification: 'Exercise the decision order' }]),
      requestToolApproval: async () => assert.fail('Explicit deny reached a human'),
      evaluateCommand: async () => assert.fail('Explicit deny reached model review'),
      toolHandlers: { run: async () => assert.fail('Explicit deny reached the executor') },
      onEvent: (event) => events.push(event),
    });
    assert.ok(events.some((event) => event.type === 'permission:decision'
      && event.executed === false && event.reason === 'permission_denied'));
  }
});

test('an unattended review timeout blocks execution without creating a pending human approval', async (t) => {
  __setSandboxProbeTestHooks({ osConfineReady: () => true });
  t.after(() => __setSandboxProbeTestHooks(null));
  const results = [];
  await runAgentLoop({
    model: 'fixture', approvalMode: 'auto', unattendedCommandReview: true, skipAnalysisNudge: true,
    config: { sandbox: { mode: 'read-only' }, model: { fast_name: 'fixture-lite', fast_timeout_ms: 1000 } },
    requestCompletion: completionFor([{ command: 'git status', sandbox_permissions: 'workspace-write', justification: 'Exercise timeout handling' }]),
    evaluateCommand: async () => new Promise(() => {}),
    requestToolApproval: async () => assert.fail('Unattended review requested a human'),
    toolHandlers: { run: async () => assert.fail('Timed-out evaluation executed') },
    onEvent: (event) => { if (event.type === 'tool:result') results.push(event); },
  });
  assert.equal(results.length, 1);
  assert.equal(results[0].blocked, true);
  assert.match(results[0].permissionReason, /timeout/);
});

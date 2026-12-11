import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCommandPolicy, isHardPolicyBlock } from '../src/core/command-policy.js';
import { resolveShellApprovalStrategy } from '../src/core/agent-loop.js';
import { inspectShellCommandPaths } from '../src/core/shell-path-policy.js';

const PS_ROOT = 'D:\\lmt-batch';
const PATH_COMMAND = "$env:PATH = 'D:\\apache-maven-3.8.3\\bin;' + $env:PATH; mvn -v 2>&1 | Select-Object -First 5";
const MVN_COMMAND = "& 'D:\\apache-maven-3.8.3\\bin\\mvn.cmd' -v";

function winConfig({ approval = 'review', sandbox = { enabled: false } } = {}) {
  return {
    shell: { default: 'powershell' },
    execution: { approval_mode: approval },
    sandbox,
    policy: {
      safe_mode: true,
      allowed_paths: [],
      command_allowlist: [],
      blocked_commands: [],
      blocked_path_patterns: [],
      blocked_command_patterns: ['rm -rf /'],
    },
  };
}

const evaluate = (command, config, options) => evaluateCommandPolicy(command, config, PS_ROOT, 'win32', options);

test('sandbox off + no-review: outside-workspace paths are not hard-blocked', () => {
  const config = winConfig({ approval: 'full_access' });
  assert.equal(evaluate(PATH_COMMAND, config).allowed, true);
  assert.equal(evaluate(MVN_COMMAND, config).allowed, true);
});

test('runtime approvalMode overrides config when deciding the bypass', () => {
  const config = winConfig({ approval: 'review' });
  assert.equal(evaluate(MVN_COMMAND, config).allowed, false);
  assert.equal(evaluate(MVN_COMMAND, config, { approvalMode: 'full_access' }).allowed, true);
  const noReview = winConfig({ approval: 'full_access' });
  assert.equal(evaluate(MVN_COMMAND, noReview, { approvalMode: 'review' }).allowed, false, 'a runtime review mode wins over a stale full_access config');
});

test('explicit danger-full-access sandbox mode lifts the guard, plain sandbox-off review/auto keeps it', () => {
  const full = winConfig({ approval: 'review', sandbox: { enabled: 'auto', mode: 'danger-full-access' } });
  assert.equal(evaluate(MVN_COMMAND, full).allowed, true);
  for (const approval of ['review', 'auto']) {
    const result = evaluate(MVN_COMMAND, winConfig({ approval }));
    assert.equal(result.allowed, false, approval);
    assert.match(result.reason, /^absolute path outside workspace/);
  }
});

test('sandbox-off path escapes are approvable; protected paths and blocked commands stay hard', () => {
  const result = evaluate(MVN_COMMAND, winConfig({ approval: 'review' }));
  assert.equal(result.allowed, false);
  assert.equal(result.approvable, true);
  assert.deepEqual(result.outsidePaths, ['D:\\apache-maven-3.8.3\\bin\\mvn.cmd']);
  assert.equal(isHardPolicyBlock(result), false);
  assert.equal(isHardPolicyBlock({ allowed: false, reason: 'blocked protected system path' }), true);
  assert.equal(isHardPolicyBlock({ allowed: false, reason: 'blocked command: remove-item' }), true);
  assert.equal(isHardPolicyBlock({ allowed: false, reason: 'blocked by dangerous command pattern' }), true);
  assert.equal(isHardPolicyBlock({ allowed: true }), false);
});

test('confined sandbox keeps the guard hard even with no-review and points at sandbox escalation', () => {
  const config = winConfig({ approval: 'full_access', sandbox: { enabled: true, mode: 'workspace-write', backend: 'os' } });
  const result = evaluate(MVN_COMMAND, config);
  assert.equal(result.allowed, false);
  assert.match(result.reason, /^absolute path outside workspace/);
  assert.equal(isHardPolicyBlock(result), true);
  assert.match(result.suggestion, /sandbox_permissions/);
});

test('dangerous command patterns still block under no-review', () => {
  const config = winConfig({ approval: 'full_access' });
  assert.equal(evaluate('rm -rf /', config).allowed, false);
});

test('resolveShellApprovalStrategy honours the approval mode for the path gate', () => {
  const config = winConfig({ approval: 'full_access' });
  const free = resolveShellApprovalStrategy({
    command: MVN_COMMAND, config, workspaceRoot: PS_ROOT, approvalMode: 'full_access', platform: 'win32',
  });
  assert.equal(free.deterministicGate, false);
  assert.equal(free.policyCheck.allowed, true);
  const review = resolveShellApprovalStrategy({
    command: MVN_COMMAND, config: winConfig({ approval: 'review' }), workspaceRoot: PS_ROOT, approvalMode: 'review', platform: 'win32',
  });
  assert.equal(review.deterministicGate, false, 'sandbox-off path escapes are approvable, not a hard gate');
  assert.equal(review.policyCheck.approvable, true);
});

test('PATH-style lists are split into entries instead of one path with a trailing separator', () => {
  const inspection = inspectShellCommandPaths({
    command: PATH_COMMAND,
    shell: 'powershell',
    workspaceRoot: PS_ROOT,
    allowedRoots: [PS_ROOT],
  });
  assert.deepEqual(inspection.outside.map((item) => item.value), ['D:\\apache-maven-3.8.3\\bin']);

  const bash = inspectShellCommandPaths({
    command: 'PATH=/opt/tool/bin:/home/user/app/bin: make',
    shell: 'bash',
    workspaceRoot: '/home/user/app',
    allowedRoots: ['/home/user/app'],
  });
  assert.deepEqual(bash.outside.map((item) => item.value), ['/opt/tool/bin']);
});

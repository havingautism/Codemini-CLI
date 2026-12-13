import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCommandPolicy } from '../src/core/command-policy.js';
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

const evaluate = (command, config, mode = config.execution.approval_mode) =>
  evaluateCommandPolicy(command, config, PS_ROOT, 'win32', mode);

test('without a sandbox, crossing the project boundary alone does not require approval in any mode', () => {
  for (const approval of ['review', 'auto', 'full_access']) {
    for (const sandbox of [{ enabled: false }, { enabled: 'auto', mode: 'danger-full-access' }]) {
      const config = winConfig({ approval, sandbox });
      assert.equal(evaluate('Get-Content D:\\other\\sample.txt', config).allowed, true);
      for (const command of [PATH_COMMAND, MVN_COMMAND]) {
        const check = evaluate(command, config);
        assert.ok(!check.hardDeny && !check.outsideSandbox);
        assert.match(check.reason, /^command not in allowlist/);
      }
    }
  }
});

test('runtime approval mode overrides saved mode and never bypasses custom denies', () => {
  const config = winConfig({ approval: 'review' });
  config.policy.no_review_allow_all_commands = true;
  assert.equal(evaluate(MVN_COMMAND, config, 'full_access').allowed, true);
  config.execution.approval_mode = 'full_access';
  assert.equal(evaluate(MVN_COMMAND, config, 'review').allowed, false);
  assert.equal(evaluate('Remove-Item fixture', config, 'auto').hardDeny, true);
  config.policy.blocked_path_patterns = ['apache-maven'];
  assert.equal(evaluate(MVN_COMMAND, config).hardDeny, true);
});

test('without the opt-in, built-in system path and command restrictions still apply', () => {
  for (const approval of ['review', 'auto', 'full_access']) {
    const config = winConfig({ approval });
    assert.equal(evaluate('Get-Content C:\\Windows\\win.ini', config).hardDeny, true);
    assert.equal(evaluate('Remove-Item fixture', config).hardDeny, true);
  }
});

test('confined sandbox keeps the guard hard even with no-review and points at sandbox escalation', () => {
  const config = winConfig({ approval: 'full_access', sandbox: { enabled: true, mode: 'workspace-write', backend: 'os' } });
  const result = evaluate(MVN_COMMAND, config);
  assert.equal(result.allowed, false);
  assert.match(result.reason, /^absolute path outside workspace/);
  assert.equal(result.outsideSandbox, true);
  assert.deepEqual(result.outsidePaths, ['D:\\apache-maven-3.8.3\\bin\\mvn.cmd']);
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
  assert.equal(free.needsLlmReview, false);
  const review = resolveShellApprovalStrategy({
    command: MVN_COMMAND, config: winConfig({ approval: 'review' }), workspaceRoot: PS_ROOT, approvalMode: 'review', platform: 'win32',
  });
  assert.equal(review.deterministicGate, false, 'sandbox-off path escapes are approvable, not a hard gate');
  assert.equal(review.needsLlmReview, true);
});

test('PATH-style lists are split into entries instead of one path with a trailing separator', () => {
  const inspection = inspectShellCommandPaths({
    command: PATH_COMMAND,
    shell: 'powershell',
    workspaceRoot: PS_ROOT,
    allowedRoots: [PS_ROOT],
  });
  assert.deepEqual(inspection.outside.map((item) => item.value), ['D:\\apache-maven-3.8.3\\bin']);
  const literal = inspectShellCommandPaths({
    command: "Get-Content -LiteralPath 'D:\\external;data\\report.txt'",
    shell: 'powershell', workspaceRoot: PS_ROOT,
  });
  assert.deepEqual(literal.outside.map(item => item.value), ['D:\\external;data\\report.txt']);

  const bash = inspectShellCommandPaths({
    command: 'PATH=/opt/tool/bin:/home/user/app/bin: make',
    shell: 'bash',
    workspaceRoot: '/home/user/app',
    allowedRoots: ['/home/user/app'],
  });
  assert.deepEqual(bash.outside.map((item) => item.value), ['/opt/tool/bin']);
});

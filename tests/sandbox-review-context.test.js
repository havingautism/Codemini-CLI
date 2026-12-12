import test from 'node:test';
import assert from 'node:assert/strict';
import { runAgentLoop } from '../src/core/agent-loop.js';
import { getBuiltinTools } from '../src/core/tools.js';
import { __setSandboxProbeTestHooks } from '../src/core/sandbox-probe.js';
import { resolveShellContext } from '../src/core/shell-profile.js';
import { __setSandboxOsTestHooks, wrapShellCommandForSandbox } from '../src/core/sandbox-os.js';

const command = 'node --test tests/write-tool-contract.test.js 2>&1 | Select-Object -Last 15';
const low = { risk: 'low', recommendation: 'allow', failed: false };
const makeConfig = () => ({
  memory: { enabled: false },
  shell: { default: 'powershell' },
  policy: { safe_mode: true, command_allowlist: [], blocked_command_patterns: [] },
  sandbox: { enabled: true, mode: 'workspace-write', backend: 'os', network: 'none' },
});

test('Auto Review checks the shell configuration and explicit host and network access', async () => {
  __setSandboxProbeTestHooks({ osConfineReady: () => true });
  try {
  for (const escalate of [false, true]) {
    const config = makeConfig();
    if (escalate) config.shell.default = 'bash';
    let completions = 0;
    let prompts = 0;
    let executions = 0;
    let reviews = 0;
    await runAgentLoop({
      systemPrompt: 'test', userPrompt: 'test', model: 'test',
      workspaceRoot: process.cwd(), config, projectIsGit: true,
      approvalMode: 'auto', skipAnalysisNudge: true,
      requestCompletion: async () => ++completions === 1 ? {
        toolCalls: [{ id: 'screenshot-command', name: 'Bash', arguments: JSON.stringify({
          command,
          ...(escalate ? { sandbox_permissions: 'danger-full-access', justification: 'Run tests on the host.', network_access: true } : {}),
        }) }],
      } : { text: 'done' },
      evaluateCommand: async ({ config: reviewed, capability }) => {
        reviews++;
        assert.equal(reviewed.sandbox.enabled, !escalate);
        assert.equal(reviewed.sandbox.mode, escalate ? 'danger-full-access' : 'workspace-write');
        assert.equal(reviewed.sandbox.network, escalate ? 'allow-all' : 'none');
        // The shell the command will really run under (pwsh may be installed on Linux).
        assert.equal(reviewed.shell.default, resolveShellContext(config, { cwd: process.cwd() }).shell);
        if (escalate) assert.match(capability, /danger-full-access and network access/);
        return low;
      },
      requestToolApproval: async () => { prompts++; return { approved: false }; },
      toolHandlers: { Bash: async () => { executions++; return { ok: true }; } },
    });
    assert.equal(prompts, 0);
    assert.equal(executions, 1);
    assert.equal(reviews, 1);
    assert.equal(config.sandbox.mode, 'workspace-write');
    assert.equal(config.sandbox.network, 'none');
    assert.equal(config.shell.default, escalate ? 'bash' : 'powershell');
  }
  } finally {
    __setSandboxProbeTestHooks(null);
  }
});

test('read-only to workspace-write escalation keeps network confinement in risk advice', async (t) => {
  __setSandboxProbeTestHooks({ osConfineReady: () => true });
  t.after(() => __setSandboxProbeTestHooks(null));
  const config = makeConfig();
  config.sandbox.mode = 'read-only';
  let completions = 0;
  let reviewed = false;
  await runAgentLoop({
    systemPrompt: 'test', userPrompt: 'test', model: 'test', config,
    projectIsGit: true, approvalMode: 'auto', skipAnalysisNudge: true,
    requestCompletion: async () => ++completions === 1 ? {
      toolCalls: [{ id: 'workspace-escalation', name: 'Bash', arguments: JSON.stringify({
        command: 'npm test', sandbox_permissions: 'workspace-write', justification: 'Create test fixtures.',
      }) }],
    } : { text: 'done' },
    evaluateCommand: async ({ config: scoped }) => {
      reviewed = true;
      assert.equal(scoped.sandbox.mode, 'workspace-write');
      assert.equal(scoped.sandbox.network, 'none');
      return { ...low, recommendation: 'deny' };
    },
    requestToolApproval: async (request) => {
      assert.equal(request.approvalDetails?.permission?.effect, 'ask');
      return { approved: false };
    },
    toolHandlers: { Bash: async () => assert.fail('denied escalation executed') },
  });
  assert.equal(reviewed, true);
  assert.equal(config.sandbox.mode, 'read-only');
});

test('shell approval explains host escalation even if the model says low risk', async () => {
  for (const language of ['zh', 'en']) {
    const config = { ...makeConfig(), ui: { reply_language: language } };
    const tools = await getBuiltinTools({ workspaceRoot: process.cwd(), config });
    try {
      const name = tools.definitions.find(d => /^(run|bash|powershell)$/i.test(d.function.name)).function.name;
      const args = { command, _evaluation: low };
      const normal = await tools.handlers[name].prepareApproval(args);
      assert.equal(normal.policyBlock, null);
      const details = await tools.handlers[name].prepareApproval({ ...args,
        sandbox_permissions: 'danger-full-access', justification: 'Host verification.',
      });
      assert.match(details.policyBlock.reason, language === 'zh' ? /关闭沙箱.*需要人工确认/ : /disables the sandbox.*explicit approval/);
      assert.match(details.policyBlock.reason, /Host verification/);
    } finally { await tools.dispose(); }
  }
});

test('Windows command host receives the effective sandbox network policy', async () => {
  __setSandboxProbeTestHooks({ osConfineReady: () => true });
  __setSandboxOsTestHooks({ prepareWindowsStorePowerShell: async () => null });
  try {
    for (const network of ['none', 'allow-all']) {
      const config = makeConfig();
      config.sandbox.network = network;
      const wrapped = await wrapShellCommandForSandbox({
        command: 'Write-Output connectivity-fixture', cwd: process.cwd(),
        platform: 'win32', config, binShell: 'powershell',
      });
      const payload = JSON.parse(wrapped.args[1]);
      assert.equal(payload.networkAllowAll, network === 'allow-all');
      assert.equal(payload.runtimeConfig.network.strictAllowlist, network === 'none');
    }
  } finally {
    __setSandboxOsTestHooks(null);
    __setSandboxProbeTestHooks(null);
  }
});

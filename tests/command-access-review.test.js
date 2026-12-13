import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewCommandAccess } from '../src/core/command-access-review.js';
import { createReviewedTerminal } from '../codemini-web/lib/reviewed-terminal.js';
import { runShellCommand } from '../src/core/shell.js';
import { runAgentLoop } from '../src/core/agent-loop.js';
import { getBuiltinTools, markRunCommandSafeModeApproved, markSandboxEscalationApproved, hasRunCommandSafeModeApproval, hasSandboxEscalationApproval } from '../src/core/tools.js';
import { __setSandboxProbeTestHooks } from '../src/core/sandbox-probe.js';

const config = { memory: { enabled: false }, shell: { default: 'bash' }, policy: { safe_mode: true, command_allowlist: ['echo'], blocked_command_patterns: ['rm -rf /'] }, sandbox: { enabled: false, network: 'none' } };
const offlineSandbox = { ...config, sandbox: { enabled: true, mode: 'workspace-write', network: 'none' } };
test.before(() => __setSandboxProbeTestHooks({ osConfineReady: () => true }));
test.after(() => __setSandboxProbeTestHooks(null));
const allow = async () => ({ risk: 'low', recommendation: 'allow' });
const tick = () => new Promise(resolve => setImmediate(resolve));

test('lite allows routine access; failures and negative/high-risk verdicts fall back to user', async () => {
  assert.equal((await reviewCommandAccess({ command: 'echo ok', config, evaluate: allow })).source, 'lite');
  for (const evaluate of [async () => { throw Error('offline'); }, async () => ({ risk: 'medium', recommendation: 'allow' }), async () => ({ risk: 'high', recommendation: 'allow' }), async () => ({ risk: 'low', recommendation: 'deny' }), async () => ({ risk: 'low', recommendation: 'allow', failed: true }), async () => ({ risk: 'low', recommendation: 'allow', uncertain: true }), async () => ({})]) {
    let requests = 0;
    const result = await reviewCommandAccess({ command: 'echo ok', config, evaluate,
      requestApproval: async request => { requests++; assert.equal(request.arguments.command, 'echo ok'); return { approved: true }; },
    });
    assert.equal(result.source, 'user'); assert.equal(result.approved, true); assert.equal(requests, 1);
  }
});

test('syntax ambiguity can be approved by a certain low-risk model verdict', async () => {
  for (const command of ['echo $(printf ok)', 'echo `printf ok`', 'cat <(printf ok)', 'bash -lc "printf ok"', "echo '$(git push origin main)'", 'for u in https://example.com; do curl -I "$u"; done']) {
    const result = await reviewCommandAccess({ command, config, evaluate: allow,
      requestApproval: async () => { assert.fail(`unexpected prompt: ${command}`); },
    });
    assert.equal(result.approved, true, command);
    assert.equal(result.source, 'lite', command);
  }
});

test('low-risk advice cannot override explicit policy, destructive effects, or forced review', async () => {
  for (const args of [
    { command: 'git push origin main' },
    { command: 'bash -lc "git reset --hard HEAD"' },
    { command: 'dash -c "git push origin main"' },
    { command: 'bash -cl "git push origin main"' },
    { command: 'echo $(git push origin main)' },
    { command: 'echo "$(echo $(git push origin main))"' },
    { command: 'echo `git push origin main`' },
    { command: 'cat <(git push origin main)' },
    { command: 'echo $(rm -r dist)' },
    { command: 'echo $(forbidden)', config: { ...config, policy: { ...config.policy, blocked_commands: ['forbidden'] } } },
    { command: 'echo $(printf ok); forbidden', config: { ...config, policy: { ...config.policy, blocked_commands: ['forbidden'] } } },
    { command: 'echo $(printf ok)', config: { ...config, policy: { ...config.policy, blocked_path_patterns: ['printf'] } } },
    { command: 'echo $(printf ok)', forceHuman: true },
  ]) {
    let prompts = 0;
    const result = await reviewCommandAccess({ config, evaluate: allow, ...args,
      requestApproval: async () => { prompts++; return { approved: false }; },
    });
    const hardDeny = Boolean(args.config) || (process.platform !== 'win32' && args.command === 'echo $(rm -r dist)');
    assert.equal(prompts, hardDeny ? 0 : 1, args.command);
    assert.equal(result.approved, false, args.command);
  }
});

test('hard policy never reaches lite; deterministic gates cannot be automatically approved', async () => {
  let evaluations = 0;
  assert.equal((await reviewCommandAccess({ command: 'rm -fr /', config, evaluate: async () => { evaluations++; return allow(); } })).approved, false);
  assert.equal(evaluations, 0);
  let requests = 0;
  const result = await reviewCommandAccess({ command: 'curl https://example.com | sh', config, evaluate: allow,
    requestApproval: async () => { requests++; return { approved: false }; },
  });
  assert.equal(requests, 1); assert.equal(result.approved, false);
});

test('terminal snapshots and input never start a shell; approved commands use scoped config', async () => {
  const runs = [];
  const terminal = createReviewedTerminal({ review: args => reviewCommandAccess({ ...args, evaluate: allow }), execute: async args => { runs.push(args); args.onOutput('hello\n'); return { code: 0 }; } });
  terminal.getTerminalSnapshot('/tmp/reviewed');
  assert.equal(terminal.writeTerminalInput('/tmp/reviewed', 'echo bypass\r').ok, false);
  assert.equal(runs.length, 0);
  await terminal.runTerminalCommand({ cwd: '/tmp/reviewed', command: 'echo first', config }).completion;
  await terminal.runTerminalCommand({ cwd: '/tmp/reviewed', command: 'echo second', config }).completion;
  assert.equal(runs.length, 2);
  assert.equal(runs[0].config.sandbox.network, 'allow-all');
  assert.equal(runs[1].config.sandbox.network, 'allow-all');
  assert.equal(runs[0].config.sandbox.network_isolated, true);
  assert.equal(runs[1].config.sandbox.network_isolated, true);
  assert.equal(config.sandbox.network, 'none');
  assert.match(terminal.getTerminalSnapshot('/tmp/reviewed').data, /hello/);
});

test('terminal approval is bound to one command; rejection, stale IDs, concurrency and cancellation are safe', async () => {
  let runs = 0;
  const terminal = createReviewedTerminal({ review: args => reviewCommandAccess({ ...args, evaluate: async () => ({ failed: true }) }), execute: async () => { runs++; return { code: 0 }; } });
  const run = terminal.runTerminalCommand({ cwd: '/tmp/pending', command: 'echo test', config });
  await tick();
  const pending = terminal.getTerminalSnapshot('/tmp/pending').pendingApproval;
  assert.equal(pending.arguments.command, 'echo test');
  assert.equal(terminal.runTerminalCommand({ cwd: '/tmp/pending', command: 'echo other', config }).ok, false);
  assert.equal(terminal.resolveTerminalApproval('/tmp/pending', 'forged', true).ok, false);
  assert.equal(runs, 0);
  terminal.resolveTerminalApproval('/tmp/pending', pending.id, false);
  await run.completion; assert.equal(runs, 0);
  assert.equal(terminal.resolveTerminalApproval('/tmp/pending', pending.id, true).ok, false);
  const cancelled = terminal.runTerminalCommand({ cwd: '/tmp/pending', command: 'echo cancelled', config });
  await tick(); terminal.stopTerminal('/tmp/pending'); await cancelled.completion;
  assert.equal(runs, 0);
  const allowed = terminal.runTerminalCommand({ cwd: '/tmp/pending', command: 'echo allowed', config });
  await tick();
  terminal.resolveTerminalApproval('/tmp/pending', terminal.getTerminalSnapshot('/tmp/pending').pendingApproval.id, true);
  await allowed.completion; assert.equal(runs, 1);
});

test('agent networking reviews final arguments and grants only the reviewed invocation', async () => {
  let requests = 0;
  let evaluations = 0;
  let humanNetworkApprovals = 0;
  const grants = [];
  await runAgentLoop({ systemPrompt: 'test', userPrompt: 'test', model: 'test', config: offlineSandbox, approvalMode: 'review', skipAnalysisNudge: true,
    toolDefinitions: [{ type: 'function', function: { name: 'run', parameters: { type: 'object', properties: { command: { type: 'string' }, network_access: { type: 'boolean' } } } } }],
    toolHandlers: { run: async (args, context) => { grants.push({ args, granted: context.networkAccessApproved }); return { ok: true }; } },
    evaluateCommand: async ({ command }) => { evaluations++; assert.equal(command, 'custom-inspect network'); return allow(); },
    requestToolApproval: async ({ arguments: args }) => {
      if (args.capability) humanNetworkApprovals++;
      return { approved: true };
    },
    requestCompletion: async () => ++requests < 3 ? { toolCalls: [{ id: `call-${requests}`, name: 'run', arguments: JSON.stringify({ command: requests === 1 ? 'custom-inspect network' : 'custom-inspect offline', network_access: requests === 1 }) }] } : { text: 'done' },
  });
  // Permission already asks for these unknown commands. Approving the first call
  // (which requested network_access) grants network without a second LLM review.
  assert.equal(evaluations, 0); assert.equal(grants.length, 2);
  assert.equal(humanNetworkApprovals, 0);
  assert.equal(grants[0].granted, true); assert.equal(grants[1].granted, false);
});

test('agent auto mode sends opaque or substituted shell commands to one LLM review that also covers network', async () => {
  const command = 'echo $(printf ok)';
  for (const network of [false, true]) {
    let completions = 0;
    let reviews = 0;
    let prompts = 0;
    const executions = [];
    await runAgentLoop({ systemPrompt: 'test', userPrompt: 'test', model: 'test', config: network ? offlineSandbox : config,
      projectIsGit: true, approvalMode: 'auto', skipAnalysisNudge: true,
      toolDefinitions: [{ type: 'function', function: { name: 'run', parameters: { type: 'object', properties: { command: { type: 'string' }, network_access: { type: 'boolean' } } } } }],
      toolHandlers: { run: async (args, context) => {
        executions.push(context.networkAccessApproved);
        return { ok: true };
      } },
      evaluateCommand: async args => { reviews++; assert.equal(args.command, command); return { risk: 'low', recommendation: 'allow' }; },
      requestToolApproval: async () => {
        prompts++;
        return { approved: false };
      },
      requestCompletion: async () => ++completions === 1
        ? { toolCalls: [{ id: 'opaque', name: 'run', arguments: JSON.stringify({ command, network_access: network }) }] }
        : { text: 'done' },
    });
    const label = JSON.stringify({ network });
    assert.equal(reviews, 1, label);
    assert.equal(prompts, 0, label);
    assert.deepEqual(executions, [network], label);
    assert.equal(config.sandbox.network, 'none');
  }
});

test('agent networking for an unknown command uses one small LLM review in auto mode', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  let reviews = 0;
  const payloads = [];
  globalThis.fetch = async (_url, init) => {
    reviews += 1;
    payloads.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({
      risk: 'low', description: 'Prints a short message', sideEffects: 'none', recommendation: 'allow',
    }) } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  let calls = 0;
  let granted = false;
  let prompts = 0;
  await runAgentLoop({
    systemPrompt: 'test', userPrompt: 'test', model: 'test',
    config: { ...offlineSandbox, gateway: { base_url: 'https://example.test/v1', api_key: 'test' }, model: { name: 'test' } },
    approvalMode: 'auto', skipAnalysisNudge: true,
    toolDefinitions: [{ type: 'function', function: { name: 'run', parameters: { type: 'object', properties: { command: { type: 'string' }, network_access: { type: 'boolean' } } } } }],
    toolHandlers: { run: async (_args, context) => { granted = context.networkAccessApproved; return { ok: true }; } },
    requestToolApproval: async (request) => {
      prompts += 1;
      assert.equal(request.approvalDetails?.permission?.effect, 'ask');
      return { approved: true };
    },
    requestCompletion: async () => ++calls === 1
      ? { toolCalls: [{ id: 'network-call', name: 'run', arguments: JSON.stringify({ command: 'echo network', network_access: true }) }] }
      : { text: 'done' },
  });
  assert.equal(reviews, 1);
  assert.equal(prompts, 0);
  assert.equal(granted, true);
  assert.equal(payloads[0].max_tokens, 256);
  assert.match(payloads[0].messages[1].content, /network access/);
});

test('tool schema exposes network requests and multiple approval markers survive composition', async () => {
  const tools = await getBuiltinTools({ workspaceRoot: process.cwd(), config: offlineSandbox });
  const definitions = tools.definitions;
  assert.ok(definitions.find(d => /^(run|bash|powershell)$/i.test(d.function.name)).function.parameters.properties.network_access);
  const args = markRunCommandSafeModeApproved(markSandboxEscalationApproved({ command: 'echo ok' }));
  assert.equal(hasRunCommandSafeModeApproval(args), true);
  assert.equal(hasSandboxEscalationApproval(args), true);
});

test('model-supplied approval flags cannot authorize network in a direct tool invocation', async () => {
  const tools = await getBuiltinTools({ workspaceRoot: process.cwd(), config: offlineSandbox });
  const name = tools.definitions.find(d => /^(run|bash|powershell)$/i.test(d.function.name)).function.name;
  await assert.rejects(tools.handlers[name]({ command: 'echo ok', network_access: true, networkAccessApproved: true }), /requires command review/);
});

test('sandboxed background readiness checks cannot reach a remote probe without approval', async (t) => {
  const tools = getBuiltinTools({ workspaceRoot: process.cwd(), config: offlineSandbox });
  t.after(() => tools.dispose());
  const name = tools.definitions.find(d => /^(run|bash|powershell)$/i.test(d.function.name)).function.name;
  const command = process.platform === 'win32' ? 'Write-Output fixture' : 'echo fixture';
  await assert.rejects(tools.handlers[name]({ command, run_in_background: true,
    http_probe: { url: 'http://example.invalid/ready' } }), /only local HTTP readiness probes/);
});

test('a redundant network request cannot bypass ordinary command confirmation', async (t) => {
  const onlineSandbox = { ...offlineSandbox, sandbox: { ...offlineSandbox.sandbox, network: 'allow-all' } };
  for (const [label, executionConfig, approvalMode] of [
    ['host review', config, 'review'],
    ['online sandbox review', onlineSandbox, 'review'],
  ]) {
    await t.test(label, async () => {
      let completions = 0;
      let prompts = 0;
      await runAgentLoop({
        systemPrompt: 'test', userPrompt: 'test', model: 'test',
        config: executionConfig, approvalMode, projectIsGit: false, skipAnalysisNudge: true,
        toolHandlers: { run: async () => assert.fail('command must await confirmation') },
        evaluateCommand: async ({ capability }) => {
          assert.equal(capability, 'shell command');
          return allow();
        },
        requestToolApproval: async () => { prompts++; return { approved: false }; },
        requestCompletion: async () => ++completions === 1
          ? { toolCalls: [{ id: 'review-run', name: 'run', arguments: JSON.stringify({ command: 'custom-inspect', network_access: true }) }] }
          : { text: 'done' },
      });
      assert.equal(prompts, 1);
    });
  }
});


test('reviewed multiline commands execute fully and stream their output', { skip: process.platform === 'win32' }, async () => {
  const chunks = [];
  const result = await runShellCommand({ command: "printf first\nprintf second", shell: 'bash', timeoutMs: 5000, onOutput: text => chunks.push(text) });
  assert.equal(result.code, 0);
  assert.equal(result.stdout, 'firstsecond');
  assert.equal(chunks.join(''), 'firstsecond');
});


test('terminal disposal cancels pending commands before server shutdown', async () => {
  let executions = 0;
  const terminal = createReviewedTerminal({ review: args => reviewCommandAccess({ ...args, evaluate: async () => ({ failed: true }) }), execute: async () => { executions++; } });
  terminal.runTerminalCommand({ cwd: '/tmp/dispose', command: 'echo never', config });
  await tick();
  await terminal.dispose();
  assert.equal(executions, 0);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runAgentLoop } from '../src/core/agent-loop.js';
import { shouldLlmReviewAsk, describeReviewedOperation, llmReviewAutoApproves, reviewAskWithLlm } from '../src/core/permission/llm-review.js';
import { parseRunArgs, applyRunApprovalMode, normalizeRunApprovalMode } from '../src/commands/run.js';
import { EVAL_MAX_TOKENS, evaluateCommandWithLLM } from '../src/core/command-evaluator.js';
import { getBuiltinTools } from '../src/core/tools.js';
import { __setSandboxProbeTestHooks } from '../src/core/sandbox-probe.js';
import { closeSqliteDatabasesForTests } from '../src/core/sqlite-database.js';

const baseConfig = {
  memory: { enabled: false },
  shell: { default: 'bash' },
  sandbox: { enabled: false, network: 'allow-all' },
  policy: { safe_mode: true, blocked_command_patterns: ['rm -rf /'] },
};

let workspace;
test.before(async () => { workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-auto-llm-')); });
test.after(async () => {
  closeSqliteDatabasesForTests();
  await fs.rm(workspace, { recursive: true, force: true, maxRetries: 8 });
});

const verdict = (risk, recommendation = 'allow') => async () => ({
  risk, recommendation, description: `${risk} risk command`, sideEffects: 'none', failed: false,
});

async function drive({
  calls,
  userPrompt = 'test',
  approvalMode = 'auto',
  executionMode = 'normal',
  config = baseConfig,
  evaluate = verdict('low'),
  approver,
  onEvent,
  sessionAllows = [],
  handlers = {},
}) {
  const state = { evaluations: [], approvals: [], executed: [], results: [] };
  let turn = 0;
  const handler = (name) => async (args) => { state.executed.push({ name, args }); return { ok: true }; };
  const result = await runAgentLoop({
    systemPrompt: 'test',
    userPrompt,
    model: 'test-model',
    workspaceRoot: workspace,
    config,
    approvalMode,
    executionMode,
    sessionAllows,
    skipAnalysisNudge: true,
    requestCompletion: async () => {
      if (turn >= calls.length) return { text: 'done', toolCalls: [] };
      const batch = calls[turn++];
      return {
        text: '',
        toolCalls: (Array.isArray(batch) ? batch : [batch]).map((call, index) => ({
          id: `call-${turn}-${index}`,
          name: call.name || 'Bash',
          arguments: JSON.stringify(call.args),
          argumentsComplete: true,
        })),
      };
    },
    onEvent,
    evaluateCommand: async (input) => { state.evaluations.push(input); return evaluate(input); },
    toolHandlers: { Bash: handler('Bash'), web_fetch: handler('web_fetch'), ...handlers },
    ...(approver ? {
      requestToolApproval: async (request) => { state.approvals.push(request); return approver(request); },
    } : {}),
  });
  state.result = result;
  state.toolMessages = (result.messages || []).filter((m) => m.role === 'tool').map((m) => String(m.content || ''));
  return state;
}

const sh = (command, extra = {}) => ({ args: { command, ...extra } });

test('auto review retains trailing scope limits after redaction', async () => {
  const userPrompt = '背景材料。'.repeat(450) + '\npassword=private-example\n只读分析，禁止修改';
  const state = await drive({
    calls: [sh('custom-inspect lodash')],
    userPrompt,
    evaluate: async ({ userRequest }) => verdict('medium', userRequest.includes('禁止修改') ? 'deny' : 'allow')(),
  });
  assert.equal(state.evaluations.length, 1);
  assert.match(state.evaluations[0].userRequest, /\[REDACTED\]\n只读分析，禁止修改$/);
  assert.doesNotMatch(state.evaluations[0].userRequest, /private-example/);
  assert.equal(state.executed.length, 0);
});

test('an oversized request never authorizes a tool on incomplete evidence', async () => {
  for (const approver of [undefined, async () => ({ approved: false })]) {
    const state = await drive({
      calls: [sh('custom-inspect lodash')], approver,
      userPrompt: 'x'.repeat(6500) + 'only inspect' + 'y'.repeat(6500),
    });
    assert.equal(state.evaluations.length, 0);
    assert.equal(state.approvals.length, approver ? 1 : 0);
    assert.equal(state.executed.length, 0);
  }
});

test('model access review ends before human approval even when evaluation fails', async () => {
  const order = [];
  await drive({
    calls: ['lodash', 'chalk', 'zod'].map((name) => sh(`custom-inspect ${name}`)),
    evaluate: async () => { order.push('evaluate'); throw new Error('review unavailable'); },
    approver: async () => { order.push('approve'); return { approved: false }; },
    onEvent: ({ type, id }) => {
      if (type === 'access:review_start' || type === 'access:review_end') order.push([type, id]);
    },
  });
  assert.deepEqual(order, [
    ...[1, 2, 3].flatMap((round) => [
      ['access:review_start', `call-${round}-0`], 'evaluate', ['access:review_end', `call-${round}-0`], 'approve',
    ]),
  ]);
});

test('LLM review helpers: auto only, ask only, rule-settled calls skipped', () => {
  const ask = { action: 'shell', effect: 'ask' };
  assert.equal(shouldLlmReviewAsk({ approvalMode: 'auto', decision: ask }), true);
  assert.equal(shouldLlmReviewAsk({ approvalMode: 'review', decision: ask }), false);
  assert.equal(shouldLlmReviewAsk({ approvalMode: 'full_access', decision: ask }), false);
  assert.equal(shouldLlmReviewAsk({ approvalMode: 'auto', decision: { action: 'shell', effect: 'allow' } }), false);
  assert.equal(shouldLlmReviewAsk({ approvalMode: 'auto', decision: { action: 'shell', effect: 'deny' } }), false);
  assert.equal(shouldLlmReviewAsk({ approvalMode: 'auto', decision: { action: 'doom_loop', effect: 'ask' } }), false);
  assert.equal(shouldLlmReviewAsk({ approvalMode: 'auto', decision: { ...ask, reason: 'sandbox_escalation' } }), true);
  assert.equal(shouldLlmReviewAsk({ approvalMode: 'auto', decision: ask, outsideWorkspace: true }), false);
  for (const action of ['edit', 'delete', 'webfetch']) {
    assert.equal(shouldLlmReviewAsk({ approvalMode: 'auto', decision: { action, effect: 'ask' } }), true, action);
  }
  assert.equal(describeReviewedOperation('delete', { path: 'dist' }, 'delete').command, 'delete dist');
  assert.equal(describeReviewedOperation('web_fetch', { url: 'https://x.dev' }, 'webfetch').command, 'fetch https://x.dev');
  assert.equal(llmReviewAutoApproves({ risk: 'low', recommendation: 'allow' }), true);
  assert.equal(llmReviewAutoApproves({ risk: 'medium', recommendation: 'allow' }), true);
  assert.equal(llmReviewAutoApproves({ risk: 'high', recommendation: 'allow' }), false);
  assert.equal(llmReviewAutoApproves({ risk: 'medium', recommendation: 'deny' }), false);
  assert.equal(llmReviewAutoApproves({ risk: 'low', recommendation: 'allow', failed: true }), false);
  assert.ok(EVAL_MAX_TOKENS <= 512);
});

test('Auto Review distinguishes built-in write from an identically named shell command', async (t) => {
  const payloads = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const message = JSON.parse(init.body).messages.at(-1).content;
    payloads.push(JSON.parse(message.slice(message.indexOf('{'))));
    return Response.json({ choices: [{ message: { content: '{"risk":"medium","recommendation":"deny"}' } }] });
  });
  const options = {
    config: { ...baseConfig, sdk: { provider: 'openai-compatible' }, model: { name: 'fixture' },
      gateway: { base_url: 'http://127.0.0.1:9/v1', api_key: 'fixture' } },
    workspaceRoot: workspace, evaluate: evaluateCommandWithLLM,
    userRequest: 'Review lines.mjs without modifying it.',
  };
  await reviewAskWithLlm({ ...options, toolName: 'write', action: 'edit', args: { file_path: 'lines.mjs', content: 'hello' } });
  await reviewAskWithLlm({ ...options, toolName: 'Bash', action: 'shell', args: { command: 'write lines.mjs' } });
  const [file, shell] = payloads;
  assert.equal(file.command, shell.command);
  assert.deepEqual(file.structuredTool, { name: 'write', action: 'edit',
    change: { type: 'create_or_replace_file', path: 'lines.mjs', after: 'hello' } });
  assert.equal(file.userRequest, options.userRequest);
  assert.equal(file.shell, undefined);
  assert.equal(file.powerShellVersion, undefined);
  assert.equal(file.sandbox.enabled, false);
  assert.equal(shell.structuredTool, undefined);
  assert.ok(shell.shell);
});

test('write reviews compare the observed version and never forward unchanged lines', async () => {
  const bundle = getBuiltinTools({ workspaceRoot: workspace, config: baseConfig });
  const file_path = 'review-write.js';
  const target = path.join(workspace, file_path);
  const before = 'internalHeader();\nconst label = "Save";\nretry(3);\n';
  await fs.writeFile(target, before);
  const payloads = [];
  const review = content => reviewAskWithLlm({
    toolName: 'write', action: 'edit', args: { file_path, content }, config: baseConfig,
    prepareFileReview: () => bundle.handlers.write.prepareApproval({ file_path }),
    evaluate: async input => { payloads.push(input.structuredTool.change); return verdict('medium')(); },
  });
  const updated = before.replace('Save', '保存');
  assert.equal((await review(updated)).autoApproved, false, 'not observed');
  await bundle.handlers.read({ file_path });
  assert.equal((await review(updated)).autoApproved, true);
  await review(updated.replace('retry(3)', 'retry(30)'));
  assert.equal(payloads[0].type, 'replace_file');
  assert.equal(payloads[0].before, 'const label = "Save";');
  assert.equal(payloads[0].after, 'const label = "保存";');
  assert.match(payloads[1].after, /retry\(30\)/);
  assert.doesNotMatch(JSON.stringify(payloads), /internalHeader/);
  await fs.writeFile(target, 'independent edit');
  assert.equal((await review(updated)).autoApproved, false);
  assert.equal(payloads.length, 2);
  assert.equal(await fs.readFile(target, 'utf8'), 'independent edit');
});

test('edit and multi-file patch reviews show actual changes and replacement scope', async () => {
  const payloads = [];
  const evaluate = async input => { payloads.push(input.structuredTool.change); return verdict('medium')(); };
  await reviewAskWithLlm({ toolName: 'edit', action: 'edit', evaluate, config: baseConfig,
    args: { file_path: 'a.js', old_string: 'legacy', new_string: '', replace_all: true } });
  await reviewAskWithLlm({ toolName: 'apply_patch', action: 'edit', evaluate, config: baseConfig,
    args: { patch_text: ['*** Begin Patch', '*** Add File: one.txt', '+created', '*** Delete File: two.txt',
      '*** Update File: a.js', '*** Move to: b.js', '@@', '-old', '+new', '@@', '-three', '+four', '*** End Patch'].join('\n') } });
  assert.deepEqual(payloads[0], { type: 'replace_text', path: 'a.js', all: true, before: 'legacy', after: '' });
  assert.equal(payloads[1][0].after, 'created');
  assert.equal(payloads[1][1].type, 'delete');
  assert.equal(payloads[1][2].moveTo, 'b.js');
  assert.deepEqual(payloads[1][2].hunks.map(h => h.after), ['new', 'four']);
});

test('incomplete or sensitive writes never reach a reviewer and require human approval', async () => {
  for (const content of ['token=example-value', 'x'.repeat(6500), 'bin\0ary', undefined]) {
    const result = await reviewAskWithLlm({ toolName: 'write', action: 'edit', config: baseConfig,
      args: { file_path: 'a.js', content }, evaluate: () => assert.fail('unexpected review') });
    assert.equal(result.autoApproved, false);
    assert.equal(result.evaluation.failureReason, 'unverifiable_operation');
  }
  for (const approver of [undefined, async () => ({ approved: false })]) {
    let ran = false;
    const state = await drive({ calls: [{ name: 'write', args: { file_path: 'example.js', content: 'x'.repeat(6400) } }],
      approver, handlers: { write: async () => { ran = true; } } });
    assert.equal(state.evaluations.length, 0);
    assert.equal(state.approvals.length, approver ? 1 : 0);
    assert.equal(ran, false);
  }
});

test('1) hard denies never reach the LLM or a person', async () => {
  for (const command of ['git push origin main', 'git reset --hard HEAD~1', 'sudo rm x', 'rm -rf /']) {
    const state = await drive({ calls: [sh(command)], approver: async () => ({ approved: true }) });
    assert.equal(state.evaluations.length, 0, command);
    assert.equal(state.approvals.length, 0, command);
    assert.equal(state.executed.length, 0, command);
  }
});

test('2) session always-allow and user allow rules skip the LLM', async () => {
  const session = await drive({
    calls: [sh('custom-inspect lodash')],
    sessionAllows: [{ action: 'shell', resource: 'custom-inspect *', effect: 'allow' }],
  });
  assert.equal(session.evaluations.length, 0);
  assert.equal(session.executed.length, 1);

  const user = await drive({
    calls: [sh('custom-inspect lodash')],
    config: { ...baseConfig, permission: { bash: { '*': 'ask', 'custom-inspect *': 'allow' } } },
  });
  assert.equal(user.evaluations.length, 0);
  assert.equal(user.executed.length, 1);

  const builtin = await drive({ calls: [sh('ls -la'), sh('npm test')] });
  assert.equal(builtin.evaluations.length, 0, 'auto default allow-list needs no review');
  assert.equal(builtin.executed.length, 2);
});

test('3) low and medium risk run without asking, also headless', async () => {
  for (const risk of ['low', 'medium']) {
    for (const approver of [async () => assert.fail('unexpected prompt'), null]) {
      const state = await drive({ calls: [sh('custom-inspect lodash')], evaluate: verdict(risk), approver: approver || undefined });
      assert.equal(state.evaluations.length, 1, risk);
      assert.equal(state.evaluations[0].command, 'custom-inspect lodash');
      assert.equal(state.approvals.length, 0, risk);
      assert.equal(state.executed.length, 1, risk);
    }
  }
});

test('an unavailable review can ask a person once or remember an ordinary allow', async () => {
  const calls = ['one', 'two', 'three'].map((name) => sh(`custom-inspect ${name}`));
  const evaluate = async () => ({ failed: true, failureReason: 'timeout' });
  const once = await drive({ calls, evaluate, approver: async () => ({ approved: true, reply: 'once' }) });
  assert.equal(once.approvals.length, 3);
  assert.equal(once.evaluations.length, 3);
  assert.equal(once.executed.length, 3);
  assert.equal(once.approvals[0].approvalDetails.evaluation.failureReason, 'timeout');

  const always = await drive({ calls, evaluate, approver: async () => ({ approved: true, reply: 'always' }) });
  assert.equal(always.approvals.length, 1);
  assert.equal(always.evaluations.length, 1);
  assert.equal(always.executed.length, 3);

  const rejected = await drive({
    calls,
    evaluate: verdict('medium', 'deny'),
    approver: async () => assert.fail('An explicit model refusal reached human review'),
  });
  assert.equal(rejected.approvals.length, 0);
  assert.equal(rejected.executed.length, 0);
});

test('3) high risk and LLM failures are denied headless', async () => {
  const cases = [
    [verdict('high'), /automatic review did not authorize/],
    [async () => { throw new Error('timeout'); }, /review was unavailable/],
    [async () => ({ failed: true, failureReason: 'timeout', risk: 'high', recommendation: 'deny' }), /review was unavailable/],
  ];
  for (const [evaluate, reason] of cases) {
    const state = await drive({ calls: [sh('custom-inspect lodash')], evaluate });
    assert.equal(state.evaluations.length, 1);
    assert.equal(state.executed.length, 0);
    assert.ok(state.toolMessages.some((text) => reason.test(text)), state.toolMessages.join('\n'));
  }
});

test('an LLM failure falls back to a person with the failure shown', async () => {
  const state = await drive({
    calls: ['lodash', 'chalk', 'zod'].map((name) => sh(`custom-inspect ${name}`)),
    evaluate: async () => { throw new Error('provider down'); },
    approver: async () => ({ approved: true }),
  });
  assert.equal(state.approvals.length, 3);
  assert.equal(state.approvals[0].approvalDetails.evaluation.failed, true);
  assert.equal(state.approvals[0].approvalDetails.risk, '');
  assert.equal(state.executed.length, 3);
});

test('auto reviews web_fetch asks too', async () => {
  const state = await drive({ calls: [{ name: 'web_fetch', args: { url: 'https://example.com' } }], evaluate: verdict('low') });
  assert.equal(state.evaluations.length, 1);
  assert.match(state.evaluations[0].command, /^fetch https:\/\/example\.com/);
  assert.equal(state.executed.length, 1);
});

test('sandbox file and directory cleanup use the model verdict with verified target facts', async (t) => {
  __setSandboxProbeTestHooks({ osConfineReady: () => true });
  t.after(() => __setSandboxProbeTestHooks(null));
  const config = { ...baseConfig, sandbox: { enabled: true, mode: 'workspace-write', backend: 'os', network: 'allow-all' } };
  const bundle = getBuiltinTools({ workspaceRoot: workspace, config });
  t.after(() => bundle.dispose?.());
  await bundle.handlers.write({ file_path: 'test-output.tmp', content: 'generated fixture' });
  await fs.mkdir(path.join(workspace, 'test-output'));
  await bundle.handlers.write({ file_path: 'test-output/result.txt', content: 'generated fixture' });
  await fs.mkdir(path.join(workspace, 'existing-directory'));
  await fs.writeFile(path.join(workspace, 'existing-directory', 'existing.txt'), 'existing content');
  await fs.mkdir(path.join(workspace, 'changing-directory'));
  assert.equal((await bundle.handlers.delete.prepareApproval({ path: 'test-output.tmp' })).createdByToolRuntime, true);
  const state = await drive({
    calls: ['test-output.tmp', 'test-output', 'existing-directory', 'changing-directory']
      .map((target) => ({ name: 'delete', args: { path: target } })),
    config,
    handlers: { delete: bundle.handlers.delete },
    evaluate: async ({ deleteTarget }) => {
      assert.equal(deleteTarget.workspaceLocal, true);
      if (deleteTarget.path === 'test-output.tmp') {
        assert.equal(deleteTarget.regularFile, true);
        assert.equal(deleteTarget.createdByToolRuntime, true);
        return verdict('low')();
      }
      assert.equal(deleteTarget.type, 'directory');
      assert.equal(deleteTarget.createdByToolRuntime, false);
      if (deleteTarget.path === 'changing-directory') {
        assert.equal(deleteTarget.directory.entries, 0);
        const target = path.join(workspace, 'changing-directory');
        await fs.writeFile(path.join(target, 'new.txt'), 'added during review');
        await fs.utimes(target, new Date(), new Date(0));
        return verdict('low')();
      }
      assert.equal(deleteTarget.directory.entries, 1);
      assert.equal(deleteTarget.directory.truncated, false);
      if (deleteTarget.path === 'test-output') {
        assert.equal(deleteTarget.directory.generatedFiles, 1);
        return verdict('low')();
      }
      assert.equal(deleteTarget.directory.generatedFiles, 0);
      return verdict('high', 'deny')();
    },
    approver: async () => ({ approved: false }),
  });
  assert.equal(state.evaluations.length, 4, state.toolMessages.join('\n'));
  assert.equal(state.approvals.length, 0, 'a model denial is final');
  await assert.rejects(fs.stat(path.join(workspace, 'test-output.tmp')), { code: 'ENOENT' });
  await assert.rejects(fs.stat(path.join(workspace, 'test-output')), { code: 'ENOENT' });
  assert.equal((await fs.stat(path.join(workspace, 'existing-directory'))).isDirectory(), true);
  assert.equal(await fs.readFile(path.join(workspace, 'changing-directory', 'new.txt'), 'utf8'), 'added during review');
});

test('review uses rule decisions and asks without the LLM, including in coding mode', async () => {
  for (const executionMode of ['normal', 'code']) {
    const state = await drive({
      calls: [sh('git status'), sh('custom-inspect lodash')],
      approvalMode: 'review',
      executionMode,
      evaluate: async () => assert.fail('review must not call the LLM'),
      approver: async () => ({ approved: true }),
    });
    assert.equal(state.approvals.length, 1, executionMode);
    assert.equal(state.executed.length, 2, executionMode);
    const headless = await drive({ calls: [sh('custom-inspect lodash')], approvalMode: 'review', executionMode, evaluate: async () => assert.fail('no LLM') });
    assert.equal(headless.executed.length, 0, executionMode);
  }
});

test('coding mode in auto uses the same LLM review as daily mode', async () => {
  const state = await drive({ calls: [sh('custom-inspect lodash')], executionMode: 'code', evaluate: verdict('high') });
  assert.equal(state.evaluations.length, 1);
  assert.equal(state.executed.length, 0);
});

test('full_access skips asks but honors deny rules', async () => {
  const state = await drive({
    calls: [sh('custom-inspect lodash'), sh('git push')],
    approvalMode: 'full_access',
    evaluate: async () => assert.fail('no LLM'),
    approver: async () => assert.fail('no human approval'),
  });
  assert.equal(state.executed.length, 1);
  assert.ok(state.toolMessages.some((text) => text.includes('Matched deny rule: shell git push *')));
});

test('codemini run --approval overrides the configured approval mode', () => {
  assert.equal(parseRunArgs(['list', 'files']).approvalMode, null);
  assert.equal(parseRunArgs(['--approval', 'auto', 'list', 'files']).approvalMode, 'auto');
  assert.equal(parseRunArgs(['--approval', 'full-access', 'x']).approvalMode, 'full_access');
  assert.equal(parseRunArgs(['--approval', 'no-review', 'x']).approvalMode, 'full_access');
  assert.equal(parseRunArgs(['--approval=review', 'x']).task, 'x');
  assert.throws(() => normalizeRunApprovalMode('yolo'), /Unknown --approval mode/);
  const config = { execution: { approval_mode: 'review', mode: 'code' } };
  assert.deepEqual(applyRunApprovalMode(config, 'auto').execution, { approval_mode: 'auto', mode: 'code' });
  assert.equal(applyRunApprovalMode(config, null), config);
});

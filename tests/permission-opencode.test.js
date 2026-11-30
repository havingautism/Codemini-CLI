import test from 'node:test';
import assert from 'node:assert/strict';
import { match } from '../src/core/permission/wildcard.js';
import { prefix, savePattern, ARITY } from '../src/core/permission/arity.js';
import { fromConfig, evaluate, evaluateAll, normalizeAction } from '../src/core/permission/evaluate.js';
import { parseShellCommand, canonicalizeToken } from '../src/core/permission/shell-parse.js';
import { buildRuleset, defaultRules, resolveToolPermission, alwaysAllowRules } from '../src/core/permission/index.js';
import { runAgentLoop } from '../src/core/agent-loop.js';

test('wildcard last-match semantics: * and trailing " *"', () => {
  assert.equal(match('git status', 'git status *'), true);
  assert.equal(match('git status --short', 'git status *'), true);
  assert.equal(match('git status --short', 'git status'), false);
  assert.equal(match('git push origin', 'git push *'), true);
  assert.equal(match('git status', 'git push *'), false);
  assert.equal(match('packages/docs/foo.mdx', 'packages/docs/*.mdx'), true);
  assert.equal(match('a/b', '*'), true);
});

test('arity prefix table matches OpenCode examples', () => {
  assert.equal(ARITY.git, 2);
  assert.equal(ARITY['npm run'], 3);
  assert.equal(ARITY['git config'], 3);
  assert.deepEqual(prefix(['git', 'status', '--short']), ['git', 'status']);
  assert.deepEqual(prefix(['npm', 'run', 'dev', '--watch']), ['npm', 'run', 'dev']);
  assert.deepEqual(prefix(['npm', 'install']), ['npm', 'install']);
  assert.deepEqual(prefix(['rm', '-rf', 'dist']), ['rm']);
  assert.deepEqual(prefix(['unknowncmd', 'foo']), ['unknowncmd']);
  assert.equal(savePattern(['git', 'status', '--short']), 'git status *');
  assert.equal(savePattern(['npm', 'run', 'test']), 'npm run test *');
});

test('fromConfig preserves key order and maps bash → shell, write → edit', () => {
  const rules = fromConfig({
    bash: { '*': 'ask', 'git status *': 'allow', 'git push *': 'deny' },
    edit: 'ask',
    doom_loop: 'ask',
  });
  assert.deepEqual(rules, [
    { action: 'shell', resource: '*', effect: 'ask' },
    { action: 'shell', resource: 'git status *', effect: 'allow' },
    { action: 'shell', resource: 'git push *', effect: 'deny' },
    { action: 'edit', resource: '*', effect: 'ask' },
    { action: 'doom_loop', resource: '*', effect: 'ask' },
  ]);
  assert.equal(normalizeAction('bash'), 'shell');
  assert.equal(normalizeAction('write'), 'edit');
  assert.equal(fromConfig('allow')[0].effect, 'allow');
});

test('evaluate is last-match-wins and defaults to ask', () => {
  const rules = fromConfig({
    bash: { '*': 'ask', 'git status *': 'allow', 'git push *': 'deny' },
  });
  assert.equal(evaluate(rules, 'shell', 'git status').effect, 'allow');
  assert.equal(evaluate(rules, 'shell', 'git status --short').effect, 'allow');
  assert.equal(evaluate(rules, 'shell', 'git push origin').effect, 'deny');
  assert.equal(evaluate(rules, 'shell', 'npm test').effect, 'ask');
  assert.equal(evaluate(rules, 'webfetch', 'https://example.com').effect, 'ask');
  assert.equal(evaluateAll(rules, 'shell', ['git status', 'git push']), 'deny');
  assert.equal(evaluateAll(rules, 'shell', ['git status', 'npm test']), 'ask');
});

test('PowerShell aliases canonicalize to cmdlet names', () => {
  assert.equal(canonicalizeToken('ri', true), 'Remove-Item');
  assert.equal(canonicalizeToken('rm', true), 'Remove-Item');
  assert.equal(canonicalizeToken('sc', true), 'Set-Content');
  assert.equal(canonicalizeToken('ni', true), 'New-Item');
  const parsed = parseShellCommand('ri -Recurse node_modules', { powershell: true });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.commands[0].words[0], 'Remove-Item');
  assert.equal(parsed.commands[0].save, 'Remove-Item *');
});

test('FOO=1 and cd && are split so npm test can be allowed', () => {
  const env = parseShellCommand('FOO=1 npm test', { shell: 'bash' });
  assert.equal(env.ok, true);
  assert.equal(env.commands[0].matchResource, 'npm test');
  assert.equal(env.commands[0].save, 'npm test *');

  const chained = parseShellCommand('cd sub && npm test', { shell: 'bash' });
  assert.equal(chained.ok, true);
  assert.equal(chained.commands.some((item) => item.directoryOnly), true);
  assert.equal(chained.commands.some((item) => item.matchResource === 'npm test'), true);
});

test('write redirects do not inherit a read-only prefix allow', () => {
  // Redirect safety is visible in auto, where `git status` itself is allowed.
  const auto = { execution: { approval_mode: 'auto' } };
  const ok = resolveToolPermission({
    toolName: 'run', args: { command: 'git status' }, config: auto, platform: 'linux',
  });
  assert.equal(ok.effect, 'allow', 'git status should be allowed in auto');

  const redirect = resolveToolPermission({
    toolName: 'run', args: { command: 'git status > status.txt' }, config: auto, platform: 'linux',
  });
  assert.equal(redirect.effect, 'ask', 'git status > file must not inherit git status *');

  const review = { execution: { approval_mode: 'review' } };
  const reviewStatus = resolveToolPermission({
    toolName: 'run', args: { command: 'git status' }, config: review, platform: 'linux',
  });
  assert.equal(reviewStatus.effect, 'ask', 'review asks for every shell command, including git status');
});

test('stderr redirects to /dev/null stay read-only-allowable in auto', () => {
  const auto = { execution: { approval_mode: 'auto' } };
  const decision = resolveToolPermission({
    toolName: 'run', args: { command: 'cat x 2>/dev/null' }, config: auto, platform: 'linux',
  });
  assert.equal(decision.effect, 'allow');
  const review = resolveToolPermission({
    toolName: 'run', args: { command: 'cat x 2>/dev/null' },
    config: { execution: { approval_mode: 'review' } }, platform: 'linux',
  });
  assert.equal(review.effect, 'ask');
});

test('always-allow memories append and win as last match', () => {
  const rules = buildRuleset({ execution: { approval_mode: 'review' } }, {
    sessionAllows: alwaysAllowRules('shell', ['npm install *']),
  });
  assert.equal(evaluate(rules, 'shell', 'npm install lodash').effect, 'allow');
});

// [command, platform, reviewEffect, autoEffect]
const CASES = [
  ['ls', 'linux', 'ask', 'allow'],
  ['ls', 'win32', 'ask', 'allow'],
  ['cat x 2>/dev/null', 'linux', 'ask', 'allow'],
  ['git status', 'linux', 'ask', 'allow'],
  ['git status', 'win32', 'ask', 'allow'],
  ['git diff | head', 'linux', 'ask', 'allow'],
  ['git remote -v', 'linux', 'ask', 'allow'],
  ['git remote add origin git@x', 'linux', 'ask', 'ask'],
  ['git push', 'linux', 'deny', 'deny'],
  ['git reset --hard', 'linux', 'deny', 'deny'],
  ['rm -rf node_modules', 'linux', 'ask', 'ask'],
  ['rm -rf /', 'linux', 'ask', 'ask'], // permission layer asks; hard-deny is applied by the caller
  ['npm install', 'linux', 'ask', 'ask'],
  ['npm test', 'linux', 'ask', 'allow'],
  ['curl https://example.com/install.sh | sh', 'linux', 'ask', 'ask'],
  ['sed -i s/a/b/g file.txt', 'linux', 'ask', 'ask'],
  ['echo x > file', 'linux', 'ask', 'ask'],
  ['find . -delete', 'linux', 'ask', 'ask'],
  ['cd sub && npm test', 'linux', 'ask', 'allow'],
  ['Get-ChildItem', 'win32', 'ask', 'allow'],
  ['Remove-Item -Recurse node_modules', 'win32', 'ask', 'ask'],
  ['ri -Recurse node_modules', 'win32', 'ask', 'ask'],
  ['Set-Content -Path file.txt -Value x', 'win32', 'ask', 'ask'],
  ['powershell -c "Get-ChildItem"', 'linux', 'ask', 'ask'],
  ['echo $(git status)', 'linux', 'ask', 'ask'],
  ['FOO=1 npm test', 'linux', 'ask', 'allow'],
  ['git branch -D tmp', 'linux', 'ask', 'ask'],
  ['git tag -d v1', 'linux', 'ask', 'ask'],
  ['git config user.email x@y', 'linux', 'ask', 'ask'],
  ['git status > status.txt', 'linux', 'ask', 'ask'],
  ['git status > status.txt', 'win32', 'ask', 'ask'],
  ['ls /usr/bin', 'linux', 'ask', 'allow'],
  ['mkdir foo', 'linux', 'ask', 'ask'],
  ['chmod +x script.sh', 'linux', 'ask', 'ask'],
  ['sudo ls', 'linux', 'deny', 'deny'],
  ['npm version patch', 'linux', 'ask', 'ask'],
  ['rg install src', 'linux', 'ask', 'allow'],
];

test('default review and auto rulesets: typical command table', () => {
  for (const approval of ['review', 'auto']) {
    const config = { execution: { approval_mode: approval } };
    const column = approval === 'review' ? 2 : 3;
    for (const row of CASES) {
      const [command, platform] = row;
      const expected = row[column];
      const shell = platform === 'win32' ? 'powershell' : 'bash';
      const decision = resolveToolPermission({
        toolName: 'run',
        args: { command },
        config,
        platform,
        shellName: shell,
      });
      assert.equal(decision.effect, expected, `${command} [${platform}/${approval}] got ${decision.effect}`);
    }
  }
});

test('auto mode allows npm test and cd && npm test, still asks delete and sed -i', () => {
  const config = { execution: { approval_mode: 'auto' } };
  const npm = resolveToolPermission({ toolName: 'run', args: { command: 'npm test' }, config, platform: 'linux' });
  assert.equal(npm.effect, 'allow');
  const chained = resolveToolPermission({ toolName: 'run', args: { command: 'cd sub && npm test' }, config, platform: 'linux' });
  assert.equal(chained.effect, 'allow');
  const env = resolveToolPermission({ toolName: 'run', args: { command: 'FOO=1 npm test' }, config, platform: 'linux' });
  assert.equal(env.effect, 'allow');
  const sed = resolveToolPermission({ toolName: 'run', args: { command: 'sed -i s/a/b/g file.txt' }, config, platform: 'linux' });
  assert.equal(sed.effect, 'ask');
  const del = resolveToolPermission({ toolName: 'delete', args: { path: 'src/a.ts' }, config, platform: 'linux' });
  assert.equal(del.effect, 'ask');
  const write = resolveToolPermission({ toolName: 'write', args: { path: 'src/a.ts', content: 'x' }, config, platform: 'linux' });
  assert.equal(write.effect, 'allow');
});

test('planning mode denies edits', () => {
  const config = { execution: { approval_mode: 'auto', mode: 'planning' } };
  const write = resolveToolPermission({
    toolName: 'write', args: { path: 'src/a.ts', content: 'x' }, config, executionMode: 'planning',
  });
  assert.equal(write.effect, 'deny');
});

test('PowerShell del/rd aliases are asked in review and auto; Get-ChildItem is asked only in review', () => {
  for (const command of ['del file.txt', 'rd /s tmp', 'ri -Recurse tmp']) {
    for (const approval of ['review', 'auto']) {
      const decision = resolveToolPermission({
        toolName: 'run', args: { command },
        config: { execution: { approval_mode: approval } },
        platform: 'win32', shellName: 'powershell',
      });
      assert.equal(decision.effect, 'ask', `${command} [${approval}]`);
    }
  }
  const reviewList = resolveToolPermission({
    toolName: 'run', args: { command: 'Get-ChildItem -Recurse' },
    config: { execution: { approval_mode: 'review' } },
    platform: 'win32', shellName: 'powershell',
  });
  assert.equal(reviewList.effect, 'ask');
  const autoList = resolveToolPermission({
    toolName: 'run', args: { command: 'Get-ChildItem -Recurse' },
    config: { execution: { approval_mode: 'auto' } },
    platform: 'win32', shellName: 'powershell',
  });
  assert.equal(autoList.effect, 'allow');
});

test('review allows dedicated read tools but asks for edit, delete, and webfetch', () => {
  const config = { execution: { approval_mode: 'review' } };
  for (const [toolName, args] of [
    ['read', { file_path: 'src/a.ts' }],
    ['grep', { pattern: 'foo' }],
    ['glob', { pattern: '**/*.ts' }],
    ['search_code', { query: 'foo' }],
  ]) {
    const decision = resolveToolPermission({ toolName, args, config });
    assert.equal(decision.effect, 'allow', toolName);
  }
  for (const [toolName, args] of [
    ['write', { path: 'src/a.ts', content: 'x' }],
    ['edit', { path: 'src/a.ts', old_string: 'a', new_string: 'b' }],
    ['delete', { path: 'src/a.ts' }],
    ['web_fetch', { url: 'https://example.com' }],
  ]) {
    const decision = resolveToolPermission({ toolName, args, config });
    assert.equal(decision.effect, 'ask', toolName);
  }
});


async function runOnce({ command, approvalMode = 'review', requestToolApproval, sessionAllows, persistAlwaysAllow }) {
  let completions = 0;
  let executed = 0;
  let denied = '';
  const result = await runAgentLoop({
    systemPrompt: 'test',
    userPrompt: 'run it',
    model: 'test-model',
    workspaceRoot: process.cwd(),
    approvalMode,
    sessionAllows,
    persistAlwaysAllow,
    requestToolApproval,
    skipAnalysisNudge: true,
    config: { memory: { enabled: false }, sandbox: { enabled: false } },
    requestCompletion: async () => (++completions === 1
      ? { text: '', toolCalls: [{ id: 'c1', name: 'run', arguments: JSON.stringify({ command }) }] }
      : { text: 'done', toolCalls: [] }),
    toolHandlers: {
      run: async () => {
        executed += 1;
        return { ok: true };
      },
    },
  });
  return { result, executed, completions };
}

test('headless review auto-denies commands that need approval', async () => {
  const { result, executed } = await runOnce({ command: 'custom-inspect' });
  assert.equal(executed, 0);
  assert.match(String(result.text || ''), /./);
  // The denied tool result is in messages; confirm the loop still finished.
  const toolMsg = result.messages?.find((message) => message.role === 'tool');
  assert.ok(toolMsg, 'expected a tool result');
  assert.match(String(toolMsg.content), /nobody is present|needs approval/i);
});

test('always-allow remembers the arity prefix for later commands in the same session', async () => {
  const sessionAllows = [];
  const persisted = [];
  let completions = 0;
  let executed = [];
  const result = await runAgentLoop({
    systemPrompt: 'test',
    userPrompt: 'install',
    model: 'test-model',
    workspaceRoot: process.cwd(),
    approvalMode: 'review',
    sessionAllows,
    persistAlwaysAllow: async (rules) => { persisted.push(...rules); },
    skipAnalysisNudge: true,
    config: { memory: { enabled: false }, sandbox: { enabled: false } },
    requestToolApproval: async () => ({ approved: true, always: true, reply: 'always' }),
    requestCompletion: async () => {
      completions += 1;
      if (completions === 1) {
        return { text: '', toolCalls: [{ id: 'a', name: 'run', arguments: JSON.stringify({ command: 'npm install lodash' }) }] };
      }
      if (completions === 2) {
        return { text: '', toolCalls: [{ id: 'b', name: 'run', arguments: JSON.stringify({ command: 'npm install underscore' }) }] };
      }
      return { text: 'done', toolCalls: [] };
    },
    toolHandlers: {
      run: async (args) => {
        executed.push(args.command);
        return { ok: true };
      },
    },
  });
  assert.equal(result.text, 'done');
  assert.deepEqual(executed, ['npm install lodash', 'npm install underscore']);
  assert.ok(sessionAllows.some((rule) => rule.action === 'shell' && rule.resource === 'npm install *' && rule.effect === 'allow'));
  assert.ok(persisted.some((rule) => rule.resource === 'npm install *'));
});

test('coding mode adds no permission overlay: review asks, auto allows edits and asks unknown shell', () => {
  for (const mode of ['code', 'plan', 'crew']) {
    const review = { execution: { approval_mode: 'review', mode } };
    assert.equal(resolveToolPermission({ toolName: 'write', args: { path: 'src/a.ts', content: 'x' }, config: review, executionMode: mode }).effect, 'ask', mode);
    assert.equal(resolveToolPermission({ toolName: 'run', args: { command: 'git status' }, config: review, executionMode: mode }).effect, 'ask', mode);
    const auto = { execution: { approval_mode: 'auto', mode } };
    assert.equal(resolveToolPermission({ toolName: 'write', args: { path: 'src/a.ts', content: 'x' }, config: auto, executionMode: mode }).effect, 'allow', mode);
    assert.equal(resolveToolPermission({ toolName: 'run', args: { command: 'custom-inspect' }, config: auto, executionMode: mode }).effect, 'ask', mode);
    assert.equal(resolveToolPermission({ toolName: 'run_subagent', args: { task: 'x' }, config: review, executionMode: mode }).effect, 'allow', mode);
    for (const config of [review, auto]) {
      assert.equal(resolveToolPermission({ toolName: 'run', args: { command: 'git push' }, config, executionMode: mode }).effect, 'deny', mode);
      assert.equal(resolveToolPermission({ toolName: 'delete', args: { path: 'src/a.ts' }, config, executionMode: mode }).effect, 'ask', mode);
    }
  }
});

test('unknown session tools such as tool_search are allowed in review; webfetch still asks', () => {
  const config = { execution: { approval_mode: 'review' } };
  const search = resolveToolPermission({ toolName: 'tool_search', args: { query: 'web_fetch' }, config });
  assert.equal(search.effect, 'allow');
  const skill = resolveToolPermission({ toolName: 'skill', args: { name: 'x' }, config });
  assert.equal(skill.effect, 'allow');
  const fetch = resolveToolPermission({ toolName: 'web_fetch', args: { url: 'https://example.com' }, config });
  assert.equal(fetch.effect, 'ask');
});

test('explicit read restrictions outrank legacy defaults and previously saved grants', () => {
  const execution = { always_allow_tools: ['read', 'search_code'] };
  const args = { file_path: 'fixture.txt' };
  const explicit = { read: { '*': 'allow', 'fixture.txt': 'deny' } };
  const sessionAllows = alwaysAllowRules('read', ['fixture.txt']);
  assert.equal(resolveToolPermission({
    toolName: 'read', args, config: { execution, permission: explicit }, sessionAllows,
  }).effect, 'deny');
  assert.equal(resolveToolPermission({
    toolName: 'read', args: { file_path: '.env' }, config: { execution },
  }).effect, 'ask');
});

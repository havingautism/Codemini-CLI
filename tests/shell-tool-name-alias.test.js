import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { resolveToolCallName } from '../src/core/shell-tool-name.js';
import { getBuiltinTools } from '../src/core/tools.js';
import { createToolRuntime } from '../src/core/tool-runtime.js';
import { runAgentLoop } from '../src/core/agent-loop.js';
import { buildDefaultSystemPrompt } from '../src/core/default-system-prompt.js';
import { loadConfig } from '../src/core/config-store.js';

const WIN = ['read', 'edit', 'write', 'Powershell', 'grep', 'tool_search'];
const NIX = ['read', 'edit', 'write', 'Bash', 'grep', 'tool_search'];

test('generic shell aliases select the sole shell; interpreter aliases stay in their family', () => {
  for (const name of ['run', 'shell', 'Shell', 'run_shell', 'shell_command', 'run_command', 'execute_command', 'terminal']) {
    assert.equal(resolveToolCallName(name, WIN), 'Powershell', name);
    assert.equal(resolveToolCallName(name, NIX), 'Bash', name);
  }
  for (const name of ['Powershell', 'PowerShell', 'powershell', 'POWERSHELL', 'pwsh', 'PwSh']) {
    assert.equal(resolveToolCallName(name, WIN), 'Powershell', name);
    assert.equal(resolveToolCallName(name, NIX), name, name);
  }
  assert.equal(resolveToolCallName('bAsH', NIX), 'Bash');
  assert.equal(resolveToolCallName('bAsH', WIN), 'bAsH');
  for (const name of ['sh', 'zsh', 'cmd']) {
    assert.equal(resolveToolCallName(name, WIN), name, name);
    assert.equal(resolveToolCallName(name, NIX), name, name);
  }
  assert.equal(resolveToolCallName('pwsh', ['Bash', 'Powershell']), 'Powershell');
  assert.equal(resolveToolCallName('pwsh', ['Powershell', 'PowerShell']), 'pwsh');
  assert.equal(resolveToolCallName('pwsh', ['pwsh', 'Powershell']), 'pwsh');
});

test('non-shell names resolve case-insensitively, unknown names stay unchanged', () => {
  assert.equal(resolveToolCallName('Read', WIN), 'read');
  assert.equal(resolveToolCallName(' Tool_Search ', WIN), 'tool_search');
  assert.equal(resolveToolCallName('nope', WIN), 'nope');
  assert.equal(resolveToolCallName('edit', WIN), 'edit');
  // Ambiguous: two shell tools registered, alias must not guess.
  assert.equal(resolveToolCallName('shell', ['Bash', 'Powershell']), 'shell');
  // No shell tool registered (hidden by sandbox policy): no alias target.
  assert.equal(resolveToolCallName('powershell', ['read', 'edit']), 'powershell');
  // Case-only duplicates are ambiguous.
  assert.equal(resolveToolCallName('FOO', ['Foo', 'foo']), 'FOO');
});

test('ToolRuntime maps aliased model calls before visibility and validation', async () => {
  const config = await loadConfig();
  for (const [platform, expected] of [['win32', 'Powershell'], ['linux', 'Bash']]) {
    const builtin = getBuiltinTools({ config, platform, workspaceRoot: process.cwd() });
    const runtime = createToolRuntime({
      definitions: builtin.definitions,
      handlers: builtin.handlers,
      formatters: builtin.formatters,
    });
    const variant = platform === 'win32' ? 'powershell' : 'bash';
    const mixedCase = platform === 'win32' ? 'PowerShell' : 'bAsH';
    const { calls } = runtime.beginModelResponse([
      { id: 'a', name: variant, arguments: '{"command":"mvn -v"}' },
      { id: 'b', name: mixedCase, arguments: '{"command":"mvn -v"}' },
      { id: 'c', name: 'run', arguments: '{"command":"mvn -v"}' },
      { id: 'd', name: expected, arguments: '{"command":"mvn -v"}' },
    ]);
    for (const call of calls) {
      assert.equal(call.toolName, expected, `${platform} ${call.call.name}`);
      assert.equal(call.isModelVisible, true);
      assert.equal(runtime.has(call.toolName), true);
    }
    assert.equal(calls[0].requestedName, variant);
    assert.equal(calls[3].requestedName, undefined);
  }
});

test('agent loop reports an unavailable interpreter without rewriting or dispatching it', async () => {
  for (const [registered, unavailable] of [['Bash', 'PowerShell'], ['Powershell', 'bash']]) {
    const executed = [];
    let round = 0;
    const command = 'echo alias-ok';
    const result = await runAgentLoop({
      systemPrompt: 'test',
      userPrompt: 'print a test marker',
      model: 'test-model',
      config: { memory: { enabled: false }, sandbox: { enabled: false } },
      approvalMode: 'full_access',
      skipAnalysisNudge: true,
      toolDefinitions: [{ type: 'function', function: {
        name: registered,
        parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
      } }],
      toolHandlers: { [registered]: async (args) => { executed.push(args.command); return { ok: true }; } },
      requestCompletion: async () => ++round === 1
        ? { toolCalls: [
            { id: 'explicit', name: unavailable, arguments: JSON.stringify({ command }) },
            { id: 'generic', name: 'shell', arguments: JSON.stringify({ command }) },
          ] }
        : { text: 'done', toolCalls: [] },
    });
    assert.deepEqual(executed, [command]);
    const history = result.messages.find((message) => message.tool_calls);
    assert.deepEqual(history.tool_calls.map((call) => call.function.name), [unavailable, registered]);
    const blocked = result.messages.find((message) => message.tool_call_id === 'explicit');
    const output = JSON.parse(blocked.content);
    assert.equal(output.error, 'Tool "' + unavailable + '" is not available in this model turn');
    assert.deepEqual(output.available_tools, [registered]);
  }
});

// Identifier-like tokens in model-facing text, limited to names that are tools on
// some platform or legacy/alias shell tool names, so shell builtins (`trap`) are ignored.
const LEGACY_SHELL_NAMES = new Set(['run', 'shell', 'pwsh', 'cmd']);

function toolVocabulary(handlersByPlatform) {
  const vocab = new Set(LEGACY_SHELL_NAMES);
  for (const names of handlersByPlatform) for (const n of names) vocab.add(n);
  return vocab;
}

function mentionedToolNames(text, vocab) {
  const tokens = new Set();
  for (const m of text.matchAll(/\bTool: ([A-Za-z_]\w*)\(/g)) tokens.add(m[1]);
  for (const m of text.matchAll(/`([A-Za-z_]\w*)`/g)) tokens.add(m[1]);
  for (const m of text.matchAll(/\b([A-Za-z_]\w*(?:\/[A-Za-z_]\w*)+)\b/g)) {
    for (const n of m[1].split('/')) tokens.add(n);
  }
  for (const m of text.matchAll(/\b(?:Use|via|call) ([A-Za-z_]\w*)\b/g)) tokens.add(m[1]);
  return [...tokens].filter((n) => vocab.has(n) || vocab.has(n.toLowerCase()) && /^[a-z_]+$/.test(n));
}

test('every tool name in the system prompt and built-in skills exists in the registry', async () => {
  const config = await loadConfig();
  const builtins = {};
  for (const platform of ['win32', 'linux']) {
    builtins[platform] = getBuiltinTools({ config, platform, workspaceRoot: process.cwd() });
  }
  const vocab = toolVocabulary(Object.values(builtins).map((b) => Object.keys(b.handlers)));
  for (const platform of ['win32', 'linux']) {
    const builtin = builtins[platform];
    const known = new Set(Object.keys(builtin.handlers));
    for (const d of builtin.definitions) known.add(d.function?.name || d.name);
    const shellName = platform === 'win32' ? 'Powershell' : 'Bash';
    const prompt = await buildDefaultSystemPrompt(config, { platform, cwd: process.cwd() });
    const mentioned = mentionedToolNames(prompt, vocab);
    assert.ok(mentioned.includes(shellName), `${platform}: prompt names ${shellName}`);
    assert.deepEqual(mentioned.filter((n) => !known.has(n)), [], `${platform} system prompt mentions unregistered tools`);
    for (const d of builtin.definitions) {
      const desc = `${d.function?.description || ''} ${JSON.stringify(d.function?.parameters || {})}`;
      assert.deepEqual(mentionedToolNames(desc, vocab).filter((n) => !known.has(n)), [],
        `${platform} definition ${d.function?.name} mentions unregistered tools`);
    }
  }
  const skillFiles = [];
  const skillsDir = path.resolve('templates/skills');
  for (const dir of fs.readdirSync(skillsDir)) {
    const file = path.join(skillsDir, dir, 'SKILL.md');
    if (fs.existsSync(file)) skillFiles.push(file);
  }
  assert.ok(skillFiles.length > 0);
  const allKnown = new Set(Object.values(builtins).flatMap((b) => Object.keys(b.handlers)));
  for (const file of skillFiles) {
    const missing = mentionedToolNames(fs.readFileSync(file, 'utf8'), vocab)
      .filter((n) => !allKnown.has(n) && !allKnown.has(n.toLowerCase()));
    // Skills may name browser tools that are deferred; only legacy shell names matter here.
    assert.deepEqual(missing.filter((n) => LEGACY_SHELL_NAMES.has(n.toLowerCase())), [], `${file} names legacy shell tool`);
  }
});

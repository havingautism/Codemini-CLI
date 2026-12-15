import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { resolveToolCallName } from '../src/core/shell-tool-name.js';
import { getBuiltinTools } from '../src/core/tools.js';
import { createToolRuntime } from '../src/core/tool-runtime.js';
import { buildDefaultSystemPrompt } from '../src/core/default-system-prompt.js';
import { loadConfig } from '../src/core/config-store.js';

const WIN = ['read', 'edit', 'write', 'Powershell', 'grep', 'tool_search'];
const NIX = ['read', 'edit', 'write', 'Bash', 'grep', 'tool_search'];

test('shell tool aliases and case variants resolve to the registered shell tool', () => {
  for (const name of ['Powershell', 'PowerShell', 'powershell', 'POWERSHELL', 'pwsh', 'run', 'shell', 'Shell', 'bash', 'Bash', 'cmd']) {
    assert.equal(resolveToolCallName(name, WIN), 'Powershell', name);
  }
  for (const name of ['Bash', 'bash', 'shell', 'run', 'powershell', 'PowerShell', 'Powershell']) {
    assert.equal(resolveToolCallName(name, NIX), 'Bash', name);
  }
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
    const { calls } = runtime.beginModelResponse([
      { id: 'a', name: 'powershell', arguments: '{"command":"mvn -v"}' },
      { id: 'b', name: 'PowerShell', arguments: '{"command":"mvn -v"}' },
      { id: 'c', name: 'run', arguments: '{"command":"mvn -v"}' },
      { id: 'd', name: expected, arguments: '{"command":"mvn -v"}' },
    ]);
    for (const call of calls) {
      assert.equal(call.toolName, expected, `${platform} ${call.call.name}`);
      assert.equal(call.isModelVisible, true);
      assert.equal(runtime.has(call.toolName), true);
    }
    assert.equal(calls[0].requestedName, 'powershell');
    assert.equal(calls[3].requestedName, undefined);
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

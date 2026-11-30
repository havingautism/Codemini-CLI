import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { runAgentLoop } from '../src/core/agent-loop.js';
import { getBuiltinTools } from '../src/core/tools.js';
import { createToolRuntime } from '../src/core/tool-runtime.js';
import { loadConfig } from '../src/core/config-store.js';

let workspace;
test.before(async () => { workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-safe-mode-marker-')); });
test.after(async () => { await fs.rm(workspace, { recursive: true, force: true }); });

// `curl` is outside the default safe-mode allowlist ("command not in
// allowlist"), a soft block that an approval must lift for the run tool.
async function runCurl({ approvalMode, approver, evaluate }) {
  const loaded = await loadConfig();
  const config = { ...loaded, memory: { enabled: false }, shell: { ...loaded.shell, default: 'bash' }, sandbox: { ...loaded.sandbox, enabled: false } };
  const tools = getBuiltinTools({ workspaceRoot: workspace, config });
  try {
    const name = tools.definitions.find((d) => /^(run|bash|powershell)$/i.test(d.function.name)).function.name;
    let turn = 0;
    const result = await runAgentLoop({
      systemPrompt: 'test', userPrompt: 'test', model: 'test', workspaceRoot: workspace, config, approvalMode, skipAnalysisNudge: true,
      toolRuntime: createToolRuntime({ definitions: tools.definitions, handlers: tools.handlers, formatters: tools.formatters, deferredDefinitions: tools.deferredDefinitions, displayLabels: {} }),
      requestCompletion: async () => (++turn === 1 ? { toolCalls: [{ id: 'curl', name, arguments: JSON.stringify({ command: 'curl --version' }) }] } : { text: 'done' }),
      ...(evaluate ? { evaluateCommand: evaluate } : {}),
      ...(approver ? { requestToolApproval: approver } : {}),
    });
    return result.messages.filter((m) => m.role === 'tool').map((m) => String(m.content)).join('\n');
  } finally {
    await tools.dispose?.();
  }
}

const hasCurl = (() => { try { execFileSync('curl', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })();

test('a person-approved command outside the safe-mode allowlist really runs', { skip: !hasCurl && 'curl not installed' }, async () => {
  const output = await runCurl({ approvalMode: 'review', approver: async () => ({ approved: true }) });
  assert.match(output, /\[exit: 0\]/, output.slice(0, 200));
});

test('an LLM-approved command outside the safe-mode allowlist really runs in auto', { skip: !hasCurl && 'curl not installed' }, async () => {
  let evaluations = 0;
  const output = await runCurl({ approvalMode: 'auto', evaluate: async () => { evaluations++; return { risk: 'low', recommendation: 'allow' }; } });
  assert.match(output, /\[exit: 0\]/, output.slice(0, 200));
  assert.equal(evaluations, 1);
});

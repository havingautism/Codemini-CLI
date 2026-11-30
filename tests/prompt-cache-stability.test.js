import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { collectNestedInstructions, loadProjectInstructions } from '../src/core/project-instructions.js';
import { insertBeforeVolatileTail } from '../src/core/system-prompt-composer.js';
import {
  codingModeToolPolicy,
  codingTurnForbiddenTools,
  createCodingTurnPolicy,
  isCodingTurnToolAllowed,
} from '../src/core/coding-turn-policy.js';

async function tempDir(prefix) {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

test('user-level AGENTS.md is loaded before the project file', async () => {
  const globalDir = await tempDir('cm-global-');
  const project = await tempDir('cm-proj-');
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  process.env.CODEMINI_GLOBAL_DIR = globalDir;
  try {
    await fs.writeFile(path.join(globalDir, 'AGENTS.md'), 'Always run the linter.');
    await fs.writeFile(path.join(project, 'AGENTS.md'), 'Use pnpm.');
    const text = await loadProjectInstructions({ cwd: project });
    assert.match(text, /^<user_instructions>\nSource: .*AGENTS\.md\nAlways run the linter\.\n<\/user_instructions>/);
    assert.ok(text.indexOf('<user_instructions>') < text.indexOf('<project_instructions>'));
    assert.match(text, /Use pnpm\./);
  } finally {
    if (previous === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous;
  }
});

test('nested AGENTS.md files attach once per session, innermost first, root excluded', async () => {
  const root = await tempDir('cm-nested-');
  await fs.mkdir(path.join(root, 'pkg', 'api', 'src'), { recursive: true });
  await fs.writeFile(path.join(root, 'AGENTS.md'), 'root rules');
  await fs.writeFile(path.join(root, 'pkg', 'AGENTS.md'), 'pkg rules');
  await fs.writeFile(path.join(root, 'pkg', 'api', 'AGENTS.md'), 'api rules');
  const seen = new Set();
  const first = await collectNestedInstructions({ workspaceRoot: root, filePath: path.join(root, 'pkg', 'api', 'src', 'x.js'), seen });
  assert.match(first, /Source: pkg\/api\/AGENTS\.md\napi rules[\s\S]*Source: pkg\/AGENTS\.md\npkg rules/);
  assert.doesNotMatch(first, /root rules/);
  const again = await collectNestedInstructions({ workspaceRoot: root, filePath: path.join(root, 'pkg', 'other.js'), seen });
  assert.equal(again, '');
  assert.equal(await collectNestedInstructions({ workspaceRoot: root, filePath: path.join(os.tmpdir(), 'outside.js') }), '');
});

test('mode block goes before the memory tail and keeps the prefix byte-identical', () => {
  const stable = 'core\n\n[Reply language]\nRespond in English.\n\n<project_instructions>\nx\n</project_instructions>';
  const withMemory = `${stable}\n\n<relevant_memory>\nnote\n</relevant_memory>`;
  const out = insertBeforeVolatileTail(withMemory, 'Execution Mode: coding');
  assert.ok(out.startsWith(stable));
  assert.ok(out.indexOf('Execution Mode: coding') < out.indexOf('<relevant_memory>'));
  assert.equal(insertBeforeVolatileTail(stable, 'Execution Mode: normal'), `${stable}\n\nExecution Mode: normal`);
});

test('coding tool list does not depend on the user text; opt-outs are refused at execution', () => {
  const tools = ['run_subagent', 'fork_task', 'save_memory', 'read'];
  const listed = tools.filter((name) => isCodingTurnToolAllowed(codingModeToolPolicy({ crewActive: false }), name));
  assert.deepEqual(listed, tools);
  const optOut = createCodingTurnPolicy({ text: 'Do not use subagents, just fix it.' });
  const refused = codingTurnForbiddenTools(optOut).map((entry) => entry.name);
  assert.ok(refused.includes('run_subagent'));
  assert.ok(codingTurnForbiddenTools(optOut).every((entry) => entry.code === 'TOOL_DISABLED_THIS_TURN' && entry.reason));
  const remember = createCodingTurnPolicy({ text: 'Remember that I prefer tabs.' });
  assert.ok(!codingTurnForbiddenTools(remember).some((entry) => entry.name === 'save_memory'));
});

test('turn-level refusals reach the model with their own reason and code', async () => {
  const { runAgentLoop } = await import('../src/core/agent-loop.js');
  let requests = 0;
  let handlerCalls = 0;
  let blockedContent = '';
  await runAgentLoop({
    systemPrompt: 'sys',
    userPrompt: 'do not use subagents',
    model: 'test',
    approvalMode: 'full_access',
    skipAnalysisNudge: true,
    forbiddenTools: [{ name: 'run_subagent', code: 'TOOL_DISABLED_THIS_TURN', reason: 'The user asked not to delegate this turn; do the work directly.' }],
    config: { memory: { enabled: false } },
    toolDefinitions: [{ type: 'function', function: { name: 'run_subagent', parameters: { type: 'object', properties: {} } } }],
    toolHandlers: { run_subagent: async () => { handlerCalls += 1; return { ok: true }; } },
    requestCompletion: async () => {
      requests += 1;
      return requests === 1
        ? { text: '', toolCalls: [{ id: 'c1', name: 'run_subagent', arguments: '{}' }] }
        : { text: 'done', toolCalls: [] };
    },
    onEvent: (event) => {
      if (event?.type === 'tool:result') blockedContent = String(event.content || '');
    },
  });
  assert.equal(handlerCalls, 0);
  assert.match(blockedContent, /TOOL_DISABLED_THIS_TURN/);
  assert.match(blockedContent, /do the work directly/);
  assert.doesNotMatch(blockedContent, /fork branch/);
});

test('read attaches a nested AGENTS.md to the tool result once per session', async () => {
  const { getBuiltinTools } = await import('../src/core/tools.js');
  const root = await tempDir('cm-read-nested-');
  await fs.mkdir(path.join(root, 'pkg'), { recursive: true });
  await fs.writeFile(path.join(root, 'pkg', 'AGENTS.md'), 'pkg rules');
  await fs.writeFile(path.join(root, 'pkg', 'a.js'), 'export const a = 1;\n');
  await fs.writeFile(path.join(root, 'pkg', 'b.js'), 'export const b = 2;\n');
  const tools = getBuiltinTools({ workspaceRoot: root, config: { sandbox: { enabled: false } }, sessionId: `nested-${Date.now()}` });
  try {
    const first = await tools.handlers.read({ file_path: path.join(root, 'pkg', 'a.js') });
    assert.match(String(first.nested_instructions || ''), /Source: pkg\/AGENTS\.md\npkg rules/);
    const second = await tools.handlers.read({ file_path: path.join(root, 'pkg', 'b.js') });
    assert.equal(second.nested_instructions, undefined);
  } finally {
    await tools.dispose?.();
  }
});

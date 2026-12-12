import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadProjectInstructions } from '../src/core/project-instructions.js';

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cm-root-rules-'));
  const root = path.join(dir, 'workspace');
  const global = path.join(dir, 'global');
  const before = process.env.CODEMINI_GLOBAL_DIR;
  process.env.CODEMINI_GLOBAL_DIR = global;
  t.after(async () => {
    if (before === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = before;
    await fs.rm(dir, { recursive: true, force: true });
  });
  await fs.mkdir(root);
  await fs.mkdir(global);
  return { dir, root, global };
}

test('loads both canonical files in order, without loading hidden aliases or nested files', async (t) => {
  const { root } = await fixture(t);
  await fs.mkdir(path.join(root, '.agents'));
  await fs.writeFile(path.join(root, '.agents', 'AGENTS.md'), 'legacy duplicate');
  await fs.mkdir(path.join(root, 'src'));
  await fs.writeFile(path.join(root, 'src', 'AGENTS.md'), 'nested rules');
  await fs.writeFile(path.join(root, 'AGENTS.md'), 'Use pnpm.');
  await fs.writeFile(path.join(root, 'CLAUDE.md'), 'Run the unit tests.');
  const rules = await loadProjectInstructions({ cwd: root });
  assert.match(rules, /Source: AGENTS\.md\nUse pnpm\.\nSource: CLAUDE\.md\nRun the unit tests\./);
  assert.doesNotMatch(rules, /legacy duplicate|nested rules/);
});

test('supports common filename spellings and the existing opt-out', async (t) => {
  const { root, global } = await fixture(t);
  await fs.writeFile(path.join(root, 'agents.md'), 'agent alias');
  await fs.writeFile(path.join(root, 'Claude.md'), 'claude alias');
  await fs.writeFile(path.join(global, 'AGENTS.md'), 'user rules');
  const rules = await loadProjectInstructions({ cwd: root });
  assert.match(rules, /user rules[\s\S]*agent alias[\s\S]*claude alias/);
  assert.equal(await loadProjectInstructions({
    cwd: root,
    config: { context: { project_instructions_enabled: false } },
  }), '');
});

test('does not load parent workspace rules and preserves workspace-local fallback', async (t) => {
  const { root, dir } = await fixture(t);
  await fs.writeFile(path.join(dir, 'AGENTS.md'), 'parent rules');
  assert.equal(await loadProjectInstructions({ cwd: root }), '');
  await fs.mkdir(path.join(root, '.codemini'));
  await fs.writeFile(path.join(root, '.codemini', 'AGENTS.md'), 'legacy rules');
  const rules = await loadProjectInstructions({ cwd: root });
  assert.match(rules, /Source: \.codemini\/AGENTS\.md\nlegacy rules/);
  assert.doesNotMatch(rules, /parent rules/);
});

test('skips project instruction links outside the workspace', async (t) => {
  const { root, dir } = await fixture(t);
  const outside = path.join(dir, 'outside.md');
  await fs.writeFile(outside, 'outside rules');
  try {
    await fs.symlink(outside, path.join(root, 'AGENTS.md'), 'file');
  } catch (e) {
    if (process.platform === 'win32' && ['EPERM', 'EACCES'].includes(e?.code)) {
      return t.skip('Cannot create file symlinks without Windows privilege');
    }
    throw e;
  }
  await fs.writeFile(path.join(root, 'CLAUDE.md'), 'workspace rules');
  const rules = await loadProjectInstructions({ cwd: root });
  assert.match(rules, /workspace rules/);
  assert.doesNotMatch(rules, /outside rules/);
});

test('both project files share one prompt budget', async (t) => {
  const { root } = await fixture(t);
  await fs.writeFile(path.join(root, 'AGENTS.md'), 'A'.repeat(900));
  await fs.writeFile(path.join(root, 'CLAUDE.md'), 'C'.repeat(900));
  const rules = await loadProjectInstructions({ cwd: root, maxChars: 1000 });
  const [, first, second] = rules.match(/Source: AGENTS\.md\n([\s\S]+)\nSource: CLAUDE\.md\n([\s\S]+)\n<\/project_instructions>/);
  assert.ok(first.startsWith('A') && second.startsWith('C'));
  assert.ok(first.length + second.length <= 1000);
  assert.match(first, /truncated/);
  assert.match(second, /truncated/);
});

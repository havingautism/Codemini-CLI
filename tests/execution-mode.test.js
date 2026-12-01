import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { normalizeExecutionMode, isCodingExecutionMode, usesEngineeringRuntime, isExecutionModeInput } from '../src/core/execution-mode.js';
import { loadConfig, saveConfig } from '../src/core/config-store.js';
import { closeSqliteDatabasesForTests } from '../src/core/sqlite-database.js';
import { saveScheduledTask, getScheduledTask } from '../src/core/scheduled-task-store.js';
import { resolveToolPermission } from '../src/core/permission/index.js';
import { buildExecutionModeSwitchNotice } from '../src/core/turn-context.js';

test('plan, spec, and coding all normalize to the canonical code mode', () => {
  for (const alias of ['plan', 'spec', 'coding', 'code', 'CODE', 'Plan']) {
    assert.equal(normalizeExecutionMode(alias), 'code', alias);
    assert.equal(isCodingExecutionMode(alias), true, alias);
    assert.equal(usesEngineeringRuntime(alias), true, alias);
    assert.equal(isExecutionModeInput(alias), true, alias);
  }
  assert.equal(normalizeExecutionMode('normal'), 'normal');
  assert.equal(normalizeExecutionMode('daily'), 'normal');
  assert.equal(normalizeExecutionMode('crew'), 'crew');
  assert.equal(normalizeExecutionMode('planning'), 'planning');
  assert.equal(normalizeExecutionMode('explore-plan'), 'planning');
  assert.equal(normalizeExecutionMode('explore_plan'), 'planning');
  assert.equal(normalizeExecutionMode('nope'), 'normal');
  assert.equal(isCodingExecutionMode('planning'), false);
  assert.equal(usesEngineeringRuntime('planning'), false);
  assert.equal(isExecutionModeInput('unknown'), false);
});

test('config-store persists aliases as code and does not throw on old values', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-exec-mode-'));
  t.after(async () => { await fs.rm(dir, { recursive: true, force: true }); });
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  process.env.CODEMINI_GLOBAL_DIR = dir;
  t.after(() => {
    if (previous == null) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous;
  });

  for (const alias of ['plan', 'spec', 'coding']) {
    await saveConfig({ execution: { mode: alias, approval_mode: 'review' } });
    const loaded = await loadConfig();
    assert.equal(loaded.execution.mode, 'code', `saved ${alias}`);
    const raw = JSON.parse(await fs.readFile(path.join(dir, 'config.json'), 'utf8'));
    assert.equal(raw.execution.mode, 'code', `persisted ${alias}`);
  }
});

test('scheduled tasks accept plan and persist code', async (t) => {
  closeSqliteDatabasesForTests();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-exec-mode-sched-'));
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  process.env.CODEMINI_GLOBAL_DIR = dir;
  t.after(() => {
    closeSqliteDatabasesForTests();
    if (previous == null) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous;
  });
  const project = path.join(dir, 'project');
  await fs.mkdir(project);
  const task = saveScheduledTask({
    name: 'Legacy plan task',
    prompt: 'MODE_ALIAS_FIXTURE',
    projectDir: project,
    mode: 'plan',
    enabled: false,
    schedule: { type: 'interval', minutes: 60 },
  });
  assert.equal(task.mode, 'code');
  assert.equal(getScheduledTask(task.id).mode, 'code');
  const again = saveScheduledTask({
    name: 'Canonical code task',
    prompt: 'MODE_CODE_FIXTURE',
    projectDir: project,
    mode: 'code',
    enabled: false,
    schedule: { type: 'interval', minutes: 60 },
  });
  assert.equal(again.mode, 'code');
});

test('coding mode (code, legacy plan) follows approval_mode like daily mode', () => {
  for (const mode of ['plan', 'code']) {
    const config = { execution: { approval_mode: 'review', mode } };
    const write = resolveToolPermission({
      toolName: 'write', args: { path: 'src/a.ts', content: 'x' }, config, executionMode: mode,
    });
    assert.equal(write.effect, 'ask', mode);
    const ls = resolveToolPermission({ toolName: 'run', args: { command: 'ls' }, config, executionMode: mode });
    assert.equal(ls.effect, 'allow', mode);
    const push = resolveToolPermission({
      toolName: 'run', args: { command: 'git push' }, config, executionMode: mode,
    });
    assert.equal(push.effect, 'deny', mode);
  }
});

test('plan and code are the same execution mode in switch notices', () => {
  assert.equal(buildExecutionModeSwitchNotice('plan', 'code', { ui: { reply_language: 'zh' } }), '');
  assert.equal(buildExecutionModeSwitchNotice('coding', 'plan', { ui: { reply_language: 'en' } }), '');
  assert.match(buildExecutionModeSwitchNotice('normal', 'plan', { ui: { reply_language: 'zh' } }), /日常.+编码/);
  assert.match(buildExecutionModeSwitchNotice('code', 'normal', { ui: { reply_language: 'en' } }), /Coding.+Daily/);
});

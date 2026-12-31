import test from 'node:test';
import assert from 'node:assert/strict';
import { getBuiltinTools } from '../src/core/tools.js';
import { measureAll } from '../scripts/measure-tool-tokens.mjs';

// o200k_base tokens for what a request actually sends (active tool JSON +
// tool-related prompt). Ceilings sit a little above the trimmed baseline so a
// wording fix can land, and a schema or playbook that grows back fails.
// The five SQLite memory tools are now direct in normal mode; save_memory
// adds 172 measured wire tokens. Code/crew also include it on ordinary turns
// (execution remains gated). Preserve the original headroom, not a larger
// unbounded ceiling.
const SAVE_MEMORY_WIRE_BUDGET = 172;
const MODE_SENT_CEILINGS = {
  'linux:normal': 2630,
  'linux:code': 3050,
  'linux:crew': 4350,
  'win32:normal': 2830,
  'win32:code': 3280,
  'win32:crew': 4420,
  'win32-os:normal': 3070,
  'win32-os:code': 3620,
  'win32-os:crew': 4550,
};

test('model-facing tool tokens stay within the trimmed ceilings', async () => {
  const report = await measureAll();
  assert.equal(report.tokenizer, 'o200k_base');
  for (const mode of report.modes) {
    assert.ok(mode.promptBlocks.toolExamples > 0, mode.id);
    const ceiling = MODE_SENT_CEILINGS[mode.id] + SAVE_MEMORY_WIRE_BUDGET;
    assert.ok(Number.isFinite(ceiling), `missing ceiling for ${mode.id}`);
    assert.ok(
      mode.sentTokens <= ceiling,
      `${mode.id} sent ${mode.sentTokens} tokens, ceiling ${ceiling}`,
    );
  }

  const linux = new Map(report.catalog.linux.tools.map((tool) => [tool.name, tool]));
  const win = new Map(report.catalog.win32.tools.map((tool) => [tool.name, tool]));
  assert.ok(linux.get('save_memory').wireTokens <= SAVE_MEMORY_WIRE_BUDGET);
  assert.ok(linux.get('run_subagent').wireTokens <= 540);
  assert.ok(win.get('edit').wireTokens <= 380);
  assert.ok(win.get('read').wireTokens <= 310);
  assert.ok(linux.get('Bash').wireTokens <= 310);
  const updatePlan = report.legacy.linux.find((tool) => tool.name === 'update_plan');
  assert.ok(updatePlan.wireTokens <= 220);
  assert.equal(report.legacy.linux.some((tool) => tool.name === 'create_spec'), false);

  const browserTools = ['browser_inspect', 'browser_act', 'browser_diagnose'];
  for (const mode of report.modes) {
    const active = new Set(mode.activeTools);
    const deferred = new Set(mode.deferredTools);
    for (const name of browserTools) {
      assert.equal(active.has(name), false, `${mode.id} keeps ${name} out of the active tool list`);
      assert.equal(deferred.has(name), mode.mode === 'code', `${mode.id} deferred ${name}`);
    }
  }
});

test('alias-only parameters stay out of the model schema', () => {
  const bundle = getBuiltinTools({
    workspaceRoot: '/workspace',
    platform: 'win32',
    config: { sandbox: { enabled: false }, shell: { default: 'powershell' } },
  });
  const byName = new Map(bundle.definitions.map((tool) => [tool.function.name, tool]));
  const read = byName.get('read').function.parameters.properties;
  const edit = byName.get('edit').function.parameters.properties;
  assert.equal(read.path, undefined);
  assert.equal(read.file, undefined);
  assert.equal(read.file_path.type, 'string');
  assert.equal(edit.path, undefined);
  assert.equal(edit.old_text, undefined);
  assert.equal(edit.new_text, undefined);
  assert.equal(edit.new_content, undefined);
  assert.equal(edit.anchor_text, undefined);
  assert.equal(edit.old_string.type, 'string');
  const grep = byName.get('grep').function.parameters.properties;
  assert.equal(bundle.deferredDefinitions.grep, undefined);
  assert.equal(bundle.deferredDefinitions.glob, undefined);
  assert.equal(grep.query, undefined);
  assert.equal(grep.pattern.type, 'string');
});

test('item-level task updates are advertised only for assigned checklists', () => {
  const options = {
    workspaceRoot: '/workspace',
    platform: 'linux',
    config: { sandbox: { enabled: false } },
  };
  const schema = (assignedChecklist) => getBuiltinTools({ ...options, assignedChecklist })
    .definitions.find(({ function: fn }) => fn.name === 'tasks').function.parameters;

  const primary = schema(false);
  assert.deepEqual(Object.keys(primary.properties), ['tasks']);
  assert.deepEqual(primary.required, ['tasks']);

  const delegated = schema(true);
  assert.deepEqual(Object.keys(delegated.properties), ['tasks', 'updates']);
  assert.equal(delegated.required, undefined, 'updates-only calls must be valid');
  assert.deepEqual(delegated.properties.updates.items.required, ['id', 'status']);
});

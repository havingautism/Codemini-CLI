import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getBuiltinTools } from '../src/core/tools.js';
import { buildInvalidToolArgumentsResult } from '../src/core/tool-runtime.js';
import { __setSandboxProbeTestHooks } from '../src/core/sandbox-probe.js';
import { closeSqliteDatabasesForTests } from '../src/core/sqlite-database.js';

const STAGED = ['begin_write', 'write_chunk', 'commit_write', 'abort_write'];
const FILE_TOOLS = ['read', 'edit', 'write', 'delete'];

function bundleFor(platform, sandbox) {
  return getBuiltinTools({
    workspaceRoot: '/workspace',
    platform,
    config: {
      sandbox,
      shell: { default: platform === 'win32' ? 'powershell' : 'bash' },
      execution: { approval_mode: 'auto' },
    },
  });
}

function toolFn(bundle, name) {
  return bundle.definitions.find((definition) => definition.function.name === name)?.function;
}

function exposed(bundle) {
  return new Set([
    ...bundle.definitions.map((definition) => definition.function.name),
    ...Object.keys(bundle.deferredDefinitions || {}),
  ]);
}

test('read, edit, write, and delete schemas match across platforms', () => {
  __setSandboxProbeTestHooks({ osConfineReady: () => true });
  try {
  const sandboxes = [
    { enabled: false },
    { enabled: true, mode: 'workspace-write', backend: 'os' },
    { enabled: true, mode: 'read-only', backend: 'os' },
  ];
  for (const sandbox of sandboxes) {
    const linux = bundleFor('linux', sandbox);
    const darwin = bundleFor('darwin', sandbox);
    const win = bundleFor('win32', sandbox);
    try {
      for (const name of FILE_TOOLS) {
        const left = toolFn(linux, name);
        const mac = toolFn(darwin, name);
        const right = toolFn(win, name);
        assert.ok(left && mac && right, name);
        assert.deepEqual(mac.parameters, left.parameters, `${name} darwin parameters`);
        assert.equal(mac.description, left.description, `${name} darwin description`);
        assert.deepEqual(right.parameters, left.parameters, `${name} win32 parameters ${JSON.stringify(sandbox)}`);
        assert.equal(right.description, left.description, `${name} win32 description ${JSON.stringify(sandbox)}`);
      }
      assert.deepEqual(Object.keys(toolFn(win, 'read').parameters.properties), ['file_path', 'offset', 'limit']);
      assert.equal(toolFn(win, 'read').parameters.properties.ast_target, undefined);
      assert.equal(toolFn(win, 'edit').parameters.properties.anchor_text, undefined);
      assert.equal(toolFn(win, 'edit').parameters.properties.new_content, undefined);
      assert.deepEqual(toolFn(win, 'edit').parameters.required, ['file_path', 'old_string', 'new_string']);
      assert.equal(toolFn(win, 'write').parameters.properties.overwrite, undefined);
      assert.deepEqual(toolFn(win, 'write').parameters.required, ['file_path', 'content']);
      assert.equal(Object.keys(toolFn(win, 'write').parameters.properties).at(-1), 'content');
      if (sandbox.enabled) {
        assert.ok(toolFn(win, 'delete').parameters.properties.sandbox_permissions);
        assert.ok(toolFn(linux, 'delete').parameters.properties.sandbox_permissions);
      }
    } finally {
      linux.dispose?.();
      darwin.dispose?.();
      win.dispose?.();
    }
  }
  } finally {
    __setSandboxProbeTestHooks(null);
  }
});

test('staged write tools are absent from every platform tool list', () => {
  for (const platform of ['linux', 'darwin', 'win32']) {
    const bundle = bundleFor(platform, { enabled: false });
    try {
      const names = exposed(bundle);
      for (const name of STAGED) {
        assert.equal(names.has(name), false, `${platform} ${name}`);
        assert.equal(bundle.deferredDefinitions?.[name], undefined, `${platform} deferred ${name}`);
        assert.equal(bundle.handlers[name], undefined, `${platform} handler ${name}`);
      }
      assert.equal(names.has('apply_patch'), platform === 'win32');
      const active = new Set(bundle.definitions.map((definition) => definition.function.name));
      assert.equal(active.has('grep'), true, platform);
      assert.equal(active.has('glob'), true, platform);
      assert.equal(bundle.deferredDefinitions?.grep, undefined, platform);
      assert.equal(bundle.deferredDefinitions?.glob, undefined, platform);
    } finally {
      bundle.dispose?.();
    }
  }
});

test('Windows edit still accepts a legacy new_content rewrite', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-legacy-edit-'));
  const bundle = getBuiltinTools({
    workspaceRoot: root,
    platform: 'win32',
    config: { sandbox: { enabled: false } },
  });
  t.after(async () => {
    await bundle.dispose?.();
    closeSqliteDatabasesForTests();
    await fs.rm(root, { recursive: true, force: true });
  });
  await fs.writeFile(path.join(root, 'note.txt'), 'old line\n', 'utf8');
  await bundle.handlers.read({ path: 'note.txt' });
  const result = await bundle.handlers.edit({ path: 'note.txt', new_content: 'rewritten\n' });
  assert.equal(result.ok, true);
  assert.equal(await fs.readFile(path.join(root, 'note.txt'), 'utf8'), 'rewritten\n');
});

test('Windows write replaces an observed file without overwrite=true', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-win-write-'));
  const bundle = getBuiltinTools({
    workspaceRoot: root,
    platform: 'win32',
    config: { sandbox: { enabled: false } },
  });
  t.after(async () => {
    await bundle.dispose?.();
    closeSqliteDatabasesForTests();
    await fs.rm(root, { recursive: true, force: true });
  });
  await fs.writeFile(path.join(root, 'note.txt'), 'old\n', 'utf8');
  await assert.rejects(
    bundle.handlers.write({ file_path: 'note.txt', content: 'new\n' }),
    (error) => error?.code === 'FS_NOT_OBSERVED',
  );
  await bundle.handlers.read({ file_path: 'note.txt' });
  const replaced = await bundle.handlers.write({ path: 'note.txt', content: 'replaced\n' });
  assert.equal(replaced.ok, true);
  assert.equal(await fs.readFile(path.join(root, 'note.txt'), 'utf8'), 'replaced\n');
});

test('truncated or invalid write tells the model to skeleton then edit', () => {
  const truncated = buildInvalidToolArgumentsResult('write', {
    _parseError: 'Unterminated string in JSON at position 12048',
    _raw: '{"file_path":"report.html","content":"<html',
    _truncated: true,
  });
  assert.equal(truncated.error, 'Truncated tool arguments for write');
  assert.match(truncated.suggestion, /skeleton/i);
  assert.match(truncated.suggestion, /edit/i);
  assert.doesNotMatch(`${truncated.suggestion}\n${truncated.reason}`, /begin_write|write_chunk|staged/i);

  const invalid = buildInvalidToolArgumentsResult('write', {
    _parseError: 'Unexpected token',
    _raw: '{"file_path":',
  });
  assert.match(invalid.error, /Invalid JSON arguments for write/);
  assert.match(invalid.suggestion, /skeleton/i);
  assert.match(invalid.suggestion, /edit/i);
  assert.doesNotMatch(`${invalid.suggestion}\n${invalid.reason}`, /begin_write|write_chunk|staged/i);
});

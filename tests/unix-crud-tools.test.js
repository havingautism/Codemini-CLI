import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  getBuiltinTools,
  markSandboxEscalationApproved,
} from '../src/core/tools.js';
import { __setSandboxProbeTestHooks } from '../src/core/sandbox-probe.js';
import { createToolRuntime } from '../src/core/tool-runtime.js';
import { closeSqliteDatabasesForTests } from '../src/core/sqlite-database.js';

function names(definitions = []) {
  return definitions.map((d) => d?.function?.name || d?.name).filter(Boolean);
}

function exposedNames(bundle) {
  return new Set([
    ...names(bundle.definitions),
    ...Object.keys(bundle.deferredDefinitions || {}),
  ]);
}

test('Windows, Linux and macOS expose shell and file arguments matching sandbox policy', () => {
  __setSandboxProbeTestHooks({ osConfineReady: () => true });
  try {
    for (const [platform, commandName, backend] of [
      ['win32', 'Powershell', /srt-win/],
      ['linux', 'Bash', /bubblewrap\/Landlock/],
      ['darwin', 'Bash', /Seatbelt/],
    ]) {
      for (const [sandbox, approvalMode, expectedEscalation, networkRequest] of [
        [{ enabled: false }, 'auto', undefined, false],
        [{ enabled: true, mode: 'workspace-write', network: 'none' }, 'auto', ['danger-full-access'], true],
        [{ enabled: true, mode: 'read-only', network: 'allow-all' }, 'review', ['workspace-write', 'danger-full-access'], false],
        [{ enabled: true, mode: 'workspace-write', network: 'none' }, 'full_access', undefined, false],
      ]) {
        const bundle = getBuiltinTools({
          platform, config: { sandbox, execution: { approval_mode: approvalMode } },
        });
        const definitions = new Map(bundle.definitions.map(({ function: fn }) => [fn.name, fn]));
        const command = definitions.get(commandName);
        assert.deepEqual(command.parameters.required, ['command']);
        assert.equal(Object.keys(command.parameters.properties).at(-1), 'command');
        assert.equal(Boolean(command.parameters.properties.network_access), networkRequest);
        assert.deepEqual(command.parameters.properties.sandbox_permissions?.enum, expectedEscalation);
        assert.equal(Boolean(command.parameters.properties.justification), Boolean(expectedEscalation));
        if (sandbox.enabled) assert.match(command.description, backend);
        for (const name of ['read', 'edit', 'write', 'delete']) {
          assert.ok(definitions.get(name).parameters.properties.file_path);
        }
        assert.equal(exposedNames(bundle).has('begin_write'), false);
        assert.equal(exposedNames(bundle).has('apply_patch'), platform === 'win32');
      }
    }
  } finally {
    __setSandboxProbeTestHooks(null);
  }
});

test('writes report bounded syntax warnings while keeping the file change successful', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-syntax-'));
  t.after(async () => {
    closeSqliteDatabasesForTests();
    await fs.rm(root, { recursive: true, force: true });
  });
  const { handlers, formatters } = getBuiltinTools({
    workspaceRoot: root, platform: 'win32', config: { sandbox: { enabled: false } },
  });
  const write = await handlers.write({ path: 'example.js', content: 'const value = ;\n' });
  assert.equal(write.ok, true);
  assert.equal(await fs.readFile(path.join(root, 'example.js'), 'utf8'), 'const value = ;\n');
  assert.match(formatters.write(write), /Tree-sitter syntax warnings:\nexample\.js:1:\d+/);
  const edit = await handlers.edit({ path: 'example.js', old_string: 'value = ;', new_string: 'value = 42;' });
  assert.equal(edit.ok, true);
  assert.doesNotMatch(formatters.edit(edit), /syntax warnings/);
});

test('shell tool name follows the host on Windows and the configured shell elsewhere', () => {
  const windows = getBuiltinTools({
    workspaceRoot: process.cwd(),
    config: {
      shell: { default: 'bash' },
      sandbox: { enabled: true, mode: 'workspace-write', backend: 'os' },
    },
    platform: 'win32',
  });
  assert.ok(names(windows.definitions).includes('Powershell'));
  assert.equal(typeof windows.handlers.Powershell, 'function');
  assert.equal(windows.handlers.run, undefined);

  const powershell = getBuiltinTools({
    workspaceRoot: process.cwd(),
    config: {
      shell: { default: 'powershell' },
      sandbox: { enabled: true, mode: 'danger-full-access' },
    },
    platform: 'linux',
  });
  assert.ok(names(powershell.definitions).includes('Powershell'));
  assert.equal(typeof powershell.handlers.Powershell, 'function');
  assert.equal(powershell.handlers.run, undefined);
});

test('Windows command tool description and feedback follow sandbox state', () => {
  __setSandboxProbeTestHooks({ osConfineReady: () => true });
  try {
  const confined = getBuiltinTools({
    workspaceRoot: process.cwd(),
    config: {
      shell: { default: 'bash' },
      sandbox: { enabled: true, mode: 'workspace-write', backend: 'os' },
    },
    platform: 'win32',
  });
  const confinedShell = confined.definitions.find((d) => d?.function?.name === 'Powershell');
  assert.match(confinedShell.function.description, /OS confinement \(Windows Sandbox \(srt-win\), workspace-write\)/);
  assert.doesNotMatch(confinedShell.function.description, /microVM|project-relative/i);
  assert.ok(confinedShell.function.parameters.properties.sandbox_permissions);
  assert.match(
    confined.formatters.Powershell({ command: 'pwd', code: 0, stdout: process.cwd(), sandbox: { wrapped: true, mode: 'workspace-write', backend: 'os' } }),
    new RegExp(`\\[shell: powershell \\| sandbox: workspace-write \\| cwd: ${process.cwd().replace(/[\\.^$*+?()[\]{}|]/g, '\\$&')}`),
  );

  const unrestricted = getBuiltinTools({
    workspaceRoot: process.cwd(),
    config: {
      shell: { default: 'powershell' },
      sandbox: { enabled: true, mode: 'danger-full-access' },
    },
    platform: 'win32',
  });
  const powershell = unrestricted.definitions.find((d) => d?.function?.name === 'Powershell');
  assert.match(powershell.function.description, /directly on the Windows system without OS sandbox confinement/);
  assert.equal(powershell.function.parameters.properties.sandbox_permissions, undefined);
  assert.match(
    unrestricted.formatters.Powershell({ command: 'Get-Location', code: 0, stdout: 'C:\\repo\n' }),
    /^\[shell: powershell \| sandbox: off \| cwd:/,
  );

  const disabled = getBuiltinTools({
    workspaceRoot: process.cwd(),
    config: {
      shell: { default: 'bash' },
      sandbox: { enabled: false, mode: 'workspace-write' },
    },
    platform: 'win32',
  });
  const nativeShell = disabled.definitions.find((d) => d?.function?.name === 'Powershell');
  assert.match(nativeShell.function.description, /directly on the Windows system without OS sandbox confinement/);
  assert.equal(nativeShell.function.parameters.properties.sandbox_permissions, undefined);
  const nativeEdit = disabled.definitions.find((d) => d?.function?.name === 'edit');
  const nativeRead = disabled.definitions.find((d) => d?.function?.name === 'read');
  assert.deepEqual(nativeEdit.function.parameters.required, ['file_path', 'old_string', 'new_string']);
  assert.equal(nativeEdit.function.parameters.properties.sandbox_permissions, undefined);
  assert.doesNotMatch(nativeRead.function.description, /project-relative path/i);
  const active = new Set(names(disabled.definitions));
  const deferred = new Set(Object.keys(disabled.deferredDefinitions || {}));
  for (const name of ['begin_write', 'write_chunk', 'commit_write', 'abort_write']) {
    assert.equal(active.has(name), false, name);
    assert.equal(deferred.has(name), false, name);
  }
  assert.ok(active.has('apply_patch'));
  assert.ok(active.has('grep'));
  assert.ok(active.has('glob'));
  assert.equal(deferred.has('grep'), false);
  assert.equal(deferred.has('glob'), false);
  } finally {
    __setSandboxProbeTestHooks(null);
  }
});

test('OS confinement command tool keeps host paths', () => {
  const bundle = getBuiltinTools({
    workspaceRoot: process.cwd(),
    config: {
      shell: { default: 'bash' },
      sandbox: { enabled: true, mode: 'workspace-write', backend: 'os' },
    },
    platform: 'darwin',
  });
  const bash = bundle.definitions.find((d) => d?.function?.name === 'Bash');
  assert.match(bash.function.description, /OS confinement \(Seatbelt, workspace-write\)/);
  assert.doesNotMatch(bash.function.description, /Linux microVM sandbox/);
  const read = bundle.definitions.find((d) => d?.function?.name === 'read');
  assert.doesNotMatch(read.function.description, /project-relative path/i);
  assert.match(
    bundle.formatters.Bash({
      command: 'pwd',
      code: 0,
      stdout: '/tmp\n',
      sandbox: { wrapped: true, mode: 'workspace-write', backend: 'os' },
    }),
    /\[shell: bash \| sandbox: workspace-write \| cwd: /,
  );
  assert.doesNotMatch(
    bundle.formatters.Bash({
      command: 'pwd',
      code: 0,
      stdout: '/tmp\n',
      sandbox: { wrapped: true, mode: 'workspace-write', backend: 'os' },
    }),
    /cwd: project root/,
  );
});

test('PowerShell Node test failures retain assertion details in the tool output', () => {
  const bundle = getBuiltinTools({ workspaceRoot: process.cwd(), config: {}, platform: 'win32' });
  const stdout = [
    '✖ empty average (0.7ms)',
    'ℹ tests 1', 'ℹ suites 0', 'ℹ pass 0', 'ℹ fail 1',
    'ℹ cancelled 0', 'ℹ skipped 0', 'ℹ todo 0', 'ℹ duration_ms 68',
    '', '✖ failing tests:', '', 'test at probe.test.cjs:1:21',
    '✖ empty average (0.7ms)',
    '  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:',
    '', '  NaN !== null', '',
    ...Array.from({ length: 8 }, (_, index) => `    at stackFrame${index} (node:internal/test_runner/test:1:1)`),
    '    actual: NaN,', '    expected: null,',
  ].join('\n');
  const formatted = bundle.formatters.Powershell({ command: 'node --test probe.test.cjs', code: 1, stdout });
  assert.match(formatted, /\[test failure: exit 1\]/);
  assert.match(formatted, /AssertionError/);
  assert.match(formatted, /actual: NaN/);
  assert.match(formatted, /expected: null/);
});

test('Windows OS sandbox exposes grep and glob directly and keeps apply_patch', (t) => {
  __setSandboxProbeTestHooks({ osConfineReady: () => true });
  t.after(() => __setSandboxProbeTestHooks(null));
  const bundle = getBuiltinTools({
    workspaceRoot: process.cwd(),
    config: { sandbox: { enabled: true, mode: 'workspace-write', backend: 'os' } },
    platform: 'win32',
  });
  const active = new Set(names(bundle.definitions));
  const deferred = new Set(Object.keys(bundle.deferredDefinitions || {}));
  for (const name of ['begin_write', 'write_chunk', 'commit_write', 'abort_write']) {
    assert.equal(active.has(name), false, name);
    assert.equal(deferred.has(name), false, name);
  }
  assert.ok(active.has('apply_patch'));
  assert.equal(deferred.has('apply_patch'), false);
  assert.ok(active.has('grep'));
  assert.ok(active.has('glob'));
  assert.equal(deferred.has('grep'), false);
  assert.equal(deferred.has('glob'), false);
  const edit = bundle.definitions.find((d) => d?.function?.name === 'edit');
  assert.deepEqual(edit?.function?.parameters?.required, ['file_path', 'old_string', 'new_string']);
  assert.ok(edit?.function?.parameters?.properties?.sandbox_permissions);
  const write = bundle.definitions.find((d) => d?.function?.name === 'write');
  assert.deepEqual(write?.function?.parameters?.required, ['file_path', 'content']);
  assert.ok(write?.function?.parameters?.properties?.sandbox_permissions);
  const shell = bundle.definitions.find((d) => d?.function?.name === 'Powershell');
  assert.ok(shell?.function?.parameters?.properties?.sandbox_permissions);
});

test('approved Windows shell escalation runs npm on host PowerShell', async (t) => {
  if (process.platform !== 'win32') return t.skip('Windows host escalation');
  __setSandboxProbeTestHooks({ osConfineReady: () => true });
  t.after(() => __setSandboxProbeTestHooks(null));
  const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-host-escalation-'));
  await fs.writeFile(
    path.join(workspaceRoot, 'package.json'),
    JSON.stringify({ scripts: { test: 'node --check check.js' } }),
    'utf8',
  );
  await fs.writeFile(path.join(workspaceRoot, 'check.js'), 'const ok = true;\n', 'utf8');
  const bundle = getBuiltinTools({
    workspaceRoot,
    config: {
      policy: { allowed_paths: [] },
      shell: { default: 'bash', timeout_ms: 15_000 },
      sandbox: { enabled: true, mode: 'workspace-write', backend: 'os', network: 'allow-all' },
    },
    platform: 'win32',
  });
  try {
    const result = await bundle.handlers.Powershell(markSandboxEscalationApproved({
      command: 'npm test',
      sandbox_permissions: 'danger-full-access',
      justification: 'The command needs to run outside the sandbox.',
    }));
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.shell, 'powershell');
    assert.equal(result.sandbox?.backend, 'host');
    assert.equal(result.sandbox?.escalated, true);
  } finally {
    await bundle.dispose?.();
    await fs.rm(workspaceRoot, { recursive: true, force: true });
  }
});

test('Windows file mutations can use an approved sandbox escalation', async () => {
  const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-win-sandbox-'));
  const bundle = getBuiltinTools({
    workspaceRoot,
    config: {
      policy: { allowed_paths: [] },
      shell: { default: 'bash' },
      sandbox: { enabled: true, mode: 'read-only', backend: 'os' },
    },
    platform: 'win32',
  });
  try {
    const args = markSandboxEscalationApproved({
      path: 'note.txt',
      content: 'ok',
      sandbox_permissions: 'workspace-write',
      justification: 'Create the requested workspace file.',
    });
    await bundle.handlers.write(args);
    assert.equal(await fs.readFile(path.join(workspaceRoot, 'note.txt'), 'utf8'), 'ok');
  } finally {
    await bundle.dispose?.();
    closeSqliteDatabasesForTests();
    await fs.rm(workspaceRoot, { recursive: true, force: true });
  }
});

test('Linux promotes grep/glob and drops staged write + apply_patch', () => {
  const bundle = getBuiltinTools({
    workspaceRoot: process.cwd(),
    config: {},
    platform: 'linux',
  });
  const active = new Set(names(bundle.definitions));
  const deferred = new Set(Object.keys(bundle.deferredDefinitions || {}));
  assert.ok(active.has('grep'));
  assert.ok(active.has('glob'));
  assert.ok(active.has('edit'));
  assert.ok(active.has('write'));
  assert.ok(active.has('read'));
  assert.ok(active.has('delete'));
  assert.ok(active.has('search_code'));
  for (const name of ['begin_write', 'write_chunk', 'commit_write', 'abort_write', 'apply_patch']) {
    assert.ok(!active.has(name), `${name} should not be active on linux`);
    assert.ok(!deferred.has(name), `${name} should not be deferred on linux`);
  }
  const edit = bundle.definitions.find((d) => d?.function?.name === 'edit');
  assert.deepEqual(edit?.function?.parameters?.required, ['file_path', 'old_string', 'new_string']);
  assert.deepEqual(Object.keys(edit.function.parameters.properties), [
    'file_path', 'old_string', 'new_string', 'replace_all', 'sandbox_permissions', 'justification',
  ]);
  assert.ok(edit?.function?.parameters?.properties?.sandbox_permissions);
  assert.ok(edit?.function?.parameters?.properties?.justification);
  const write = bundle.definitions.find((d) => d?.function?.name === 'write');
  assert.deepEqual(write?.function?.parameters?.required, ['file_path', 'content']);
  assert.equal(write?.function?.parameters?.properties?.overwrite, undefined);
  assert.ok(write?.function?.parameters?.properties?.sandbox_permissions);
  assert.ok(write?.function?.parameters?.properties?.justification);
  assert.equal(Object.keys(write.function.parameters.properties).at(-1), 'content');
  const read = bundle.definitions.find((d) => d?.function?.name === 'read');
  assert.deepEqual(read?.function?.parameters?.required, ['file_path']);
  assert.deepEqual(Object.keys(read.function.parameters.properties), ['file_path', 'offset', 'limit']);
  const del = bundle.definitions.find((d) => d?.function?.name === 'delete');
  assert.deepEqual(del?.function?.parameters?.required, ['file_path']);
  assert.ok(del?.function?.parameters?.properties?.sandbox_permissions);
  const grep = bundle.definitions.find((d) => d?.function?.name === 'grep');
  assert.deepEqual(Object.keys(grep.function.parameters.properties), ['pattern', 'path', 'include', 'max_results']);
  const glob = bundle.definitions.find((d) => d?.function?.name === 'glob');
  assert.deepEqual(Object.keys(glob.function.parameters.properties), ['pattern', 'path', 'max_results']);
  const shell = bundle.definitions.find((d) => d?.function?.name === 'Bash');
  assert.ok(shell?.function?.parameters?.properties?.sandbox_permissions);
});

test('Linux keeps Codemini tools and removes Windows-only tools', () => {
  const windows = exposedNames(getBuiltinTools({
    workspaceRoot: process.cwd(),
    config: { sandbox: { enabled: true, mode: 'workspace-write', backend: 'os' } },
    platform: 'win32',
  }));
  const linux = exposedNames(getBuiltinTools({
    workspaceRoot: process.cwd(),
    config: {},
    platform: 'linux',
  }));
  assert.deepEqual(
    [...windows].filter((name) => !linux.has(name)).sort(),
    ['Powershell', 'apply_patch'],
  );
  assert.deepEqual([...linux].filter((name) => !windows.has(name)), ['Bash']);
});

test('Linux file_path aliases validate and sandbox escalation is approval-bound', async () => {
  const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-unix-crud-'));
  const bundle = getBuiltinTools({
    workspaceRoot,
    config: {
      policy: { allowed_paths: [] },
      sandbox: { enabled: true, mode: 'read-only' },
    },
    platform: 'linux',
  });
  try {
    const runtime = createToolRuntime(bundle);
    const response = runtime.beginModelResponse([
      {
        id: 'edit-alias',
        name: 'edit',
        arguments: JSON.stringify({ file_path: 'note.txt', old_string: 'a', new_string: 'b' }),
      },
      {
        id: 'write-alias',
        name: 'write',
        arguments: JSON.stringify({ file_path: 'note.txt', content: 'ok' }),
      },
    ]);
    assert.equal(response.calls[0].args._invalid_schema, undefined);
    assert.equal(response.calls[1].args._invalid_schema, undefined);
    await assert.rejects(
      runtime.execute('write', { file_path: 'note.txt', content: 'ok' }),
      (error) => error?.code === 'FS_SANDBOX_DENIED'
        && /retry this exact operation once with sandbox_permissions/i.test(error.message),
    );

    const escalation = {
      file_path: 'note.txt',
      content: 'ok',
      sandbox_permissions: 'workspace-write',
      justification: 'Create the requested workspace file.',
    };
    await assert.rejects(
      runtime.execute('write', escalation),
      /sandbox escalation requires explicit user approval/,
    );
    await runtime.execute('write', markSandboxEscalationApproved(escalation));
    assert.equal(await fs.readFile(path.join(workspaceRoot, 'note.txt'), 'utf8'), 'ok');
    await runtime.execute('delete', markSandboxEscalationApproved({
      file_path: 'note.txt',
      sandbox_permissions: 'workspace-write',
      justification: 'Delete the requested workspace file.',
    }));
    await assert.rejects(fs.stat(path.join(workspaceRoot, 'note.txt')), (error) => error?.code === 'ENOENT');
  } finally {
    await bundle.dispose?.();
    closeSqliteDatabasesForTests();
    await fs.rm(workspaceRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

test('Linux CRUD follows DSH read windows and observed-version mutation policy', async () => {
  const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-dsh-crud-'));
  await fs.writeFile(path.join(workspaceRoot, 'existing.txt'), 'alpha\nbeta\ngamma\n');
  await fs.writeFile(path.join(workspaceRoot, 'stale.txt'), 'before\n');
  const bundle = getBuiltinTools({
    workspaceRoot,
    config: {
      policy: { allowed_paths: [] },
      sandbox: { enabled: false, mode: 'danger-full-access' },
    },
    platform: 'linux',
  });
  try {
    await bundle.handlers.write({ file_path: 'created.txt', content: 'created\n' });
    assert.equal(await fs.readFile(path.join(workspaceRoot, 'created.txt'), 'utf8'), 'created\n');
    await bundle.handlers.write({ path: 'canonical.txt', file_path: 'other.txt', content: 'canonical\n' });
    assert.equal(await fs.readFile(path.join(workspaceRoot, 'canonical.txt'), 'utf8'), 'canonical\n');
    await assert.rejects(fs.access(path.join(workspaceRoot, 'other.txt')), { code: 'ENOENT' });

    await assert.rejects(
      bundle.handlers.write({ file_path: 'existing.txt', content: 'nope\n' }),
      (error) => error?.code === 'FS_NOT_OBSERVED',
    );
    await assert.rejects(
      bundle.handlers.edit({ file_path: 'existing.txt', old_string: 'alpha', new_string: 'ALPHA' }),
      (error) => error?.code === 'FS_NOT_OBSERVED',
    );

    const read = await bundle.handlers.read({ file_path: 'existing.txt', offset: 2, limit: 2 });
    assert.deepEqual(read.lines, [
      { number: 2, text: 'beta' },
      { number: 3, text: 'gamma' },
    ]);
    assert.match(bundle.formatters.read(read), /2: beta\n3: gamma/);
    await bundle.handlers.edit({
      file_path: 'existing.txt',
      old_string: 'beta',
      new_string: 'BETA',
    });
    await bundle.handlers.write({ file_path: 'existing.txt', content: 'replaced\n' });
    assert.equal(await fs.readFile(path.join(workspaceRoot, 'existing.txt'), 'utf8'), 'replaced\n');

    await bundle.handlers.read({ file_path: 'stale.txt' });
    await fs.writeFile(path.join(workspaceRoot, 'stale.txt'), 'outside\n');
    await assert.rejects(
      bundle.handlers.edit({ file_path: 'stale.txt', old_string: 'before', new_string: 'after' }),
      (error) => error?.code === 'FS_STALE_VERSION',
    );
  } finally {
    await bundle.dispose?.();
    closeSqliteDatabasesForTests();
    await fs.rm(workspaceRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

test('Linux grep/glob use the DSH search contract', async () => {
  const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-dsh-search-'));
  await fs.mkdir(path.join(workspaceRoot, 'nested'));
  await fs.writeFile(path.join(workspaceRoot, '.hidden.txt'), 'Needle\n');
  await fs.writeFile(path.join(workspaceRoot, 'nested', 'sample.ts'), 'const Needle = 1;\n');
  const bundle = getBuiltinTools({ workspaceRoot, config: {}, platform: 'linux' });
  try {
    const glob = await bundle.handlers.glob({ pattern: '*' });
    assert.ok(glob.matches.includes('.hidden.txt'));
    assert.ok(glob.matches.includes('nested/sample.ts'));
    const grep = await bundle.handlers.grep({ pattern: 'Needle', include: '*.{ts,txt}' });
    assert.equal(grep.engine, 'ripgrep');
    assert.equal(grep.matches.length, 2);
    const search = await bundle.handlers.search_code({ query: 'Needle', mode: 'text' });
    const match = search.results.find((item) => item.path.endsWith('sample.ts'));
    const args = JSON.parse(match.next.match(/^read\((.+)\)$/)[1]);
    assert.deepEqual(args, { file_path: match.path, offset: 1, limit: 160 });
    const read = await bundle.handlers.read(args);
    assert.match(read.lines[0].text, /Needle/);
    await assert.rejects(
      bundle.handlers.grep({ pattern: 'Needle', include: '*.ts,*.txt' }),
      /one positive glob pattern/,
    );
    await assert.rejects(
      bundle.handlers.grep({ pattern: '[' }),
      (error) => error?.code === 'SEARCH_INVALID_PATTERN',
    );
  } finally {
    await bundle.dispose?.();
    closeSqliteDatabasesForTests();
    await fs.rm(workspaceRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

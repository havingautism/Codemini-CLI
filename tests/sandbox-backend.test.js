import test from 'node:test';
import assert from 'node:assert/strict';
import {
  __setSandboxProbeTestHooks,
  canUseOsConfine,
  inspectSandboxAvailability,
  selectSandboxBackend,
} from '../src/core/sandbox-probe.js';
import { resolveSandboxAvailability, resolveSandboxPolicy } from '../src/core/sandbox-policy.js';
import { resolveShellContext } from '../src/core/shell-profile.js';
import { prepareSandboxExecution } from '../src/core/sandbox-backend.js';
import { __setSandboxOsTestHooks } from '../src/core/sandbox-os.js';
import { SandboxUnavailableError } from '../src/core/sandbox-errors.js';

test('selectSandboxBackend uses OS confine on every platform when it is ready', () => {
  __setSandboxProbeTestHooks({ osConfineReady: () => true });
  try {
    for (const platform of ['darwin', 'linux', 'win32']) {
      assert.equal(selectSandboxBackend({ preferred: 'auto', platform }), 'os');
      assert.equal(selectSandboxBackend({ preferred: 'os', platform }), 'os');
      assert.equal(selectSandboxBackend({ preferred: 'microsandbox', platform }), 'os');
    }
    assert.equal(canUseOsConfine('darwin'), true);
    assert.equal(canUseOsConfine('linux'), true);
    assert.equal(canUseOsConfine('win32'), true);
  } finally {
    __setSandboxProbeTestHooks(null);
  }
});

test('inspectSandboxAvailability names the OS backend', () => {
  __setSandboxProbeTestHooks({ osConfineReady: () => true });
  try {
    assert.equal(inspectSandboxAvailability({ platform: 'darwin' }).osKind, 'seatbelt');
    assert.equal(inspectSandboxAvailability({ platform: 'linux' }).osKind, 'landlock');
    const windows = inspectSandboxAvailability({ platform: 'win32' });
    assert.equal(windows.backend, 'os');
    assert.equal(windows.osKind, 'windows-sandbox');
    assert.equal(windows.confineAvailable, true);
  } finally {
    __setSandboxProbeTestHooks(null);
  }
});

test('selectSandboxBackend is none when OS confine is unavailable', () => {
  __setSandboxProbeTestHooks({ osConfineReady: () => false });
  try {
    const mac = inspectSandboxAvailability({ platform: 'darwin' });
    const windows = inspectSandboxAvailability({ platform: 'win32' });
    assert.equal(mac.backend, 'none');
    assert.equal(mac.confineAvailable, false);
    assert.equal(windows.backend, 'none');
    assert.equal(windows.confineAvailable, false);
  } finally {
    __setSandboxProbeTestHooks(null);
  }
});

test('legacy microsandbox config resolves to the OS backend', () => {
  __setSandboxProbeTestHooks({ osConfineReady: () => true });
  try {
    assert.equal(
      resolveSandboxPolicy({
        config: { sandbox: { enabled: 'auto', mode: 'workspace-write', backend: 'microsandbox' } },
        platform: 'darwin',
      }).backend,
      'os',
    );
    const context = resolveShellContext(
      { sandbox: { enabled: true, mode: 'workspace-write', backend: 'microsandbox' }, shell: { default: 'bash' } },
      { cwd: '/tmp/project', platform: 'darwin' },
    );
    assert.equal(context.sandbox.backend, 'os');
    assert.equal(context.commandPlatform, 'darwin');
    assert.equal(context.commandCwd, '/tmp/project');
    assert.equal(context.shell, 'bash');
  } finally {
    __setSandboxProbeTestHooks(null);
  }
});

test('prepareSandboxExecution dispatches Windows commands to the PowerShell sandbox host', async () => {
  __setSandboxProbeTestHooks({ osConfineReady: () => true });
  __setSandboxOsTestHooks({
    findWindowsPwsh: () => '',
    prepareWindowsStorePowerShell: async () => '',
  });
  try {
    const prepared = await prepareSandboxExecution({
      command: 'echo hi',
      config: { sandbox: { enabled: true, mode: 'workspace-write' } },
      cwd: 'C:\\repo',
      platform: 'win32',
      binShell: 'pwsh',
    });
    assert.equal(prepared.kind, 'os');
    assert.equal(prepared.executable, process.execPath);
    assert.match(prepared.args[0], /sandbox-os-command-host\.js$/);
    assert.equal(JSON.parse(prepared.args[1]).binShell, 'powershell');
  } finally {
    __setSandboxOsTestHooks(null);
    __setSandboxProbeTestHooks(null);
  }
});

test('prepareSandboxExecution fail-closed on Windows when the OS sandbox is unavailable', async () => {
  __setSandboxProbeTestHooks({ osConfineReady: () => false });
  try {
    await assert.rejects(
      () =>
        prepareSandboxExecution({
          command: 'echo hi',
          config: { sandbox: { enabled: true, mode: 'workspace-write' } },
          cwd: 'C:\\repo',
          platform: 'win32',
        }),
      (err) => err instanceof SandboxUnavailableError && /windows-install/i.test(err.message),
    );
  } finally {
    __setSandboxProbeTestHooks(null);
  }
});

test('a missing Windows sandbox blocks automatic workspace-write in every approval mode', async () => {
  __setSandboxProbeTestHooks({ osConfineReady: () => false });
  const cwd = process.cwd();
  const platform = 'win32';
  const config = { sandbox: { enabled: 'auto', mode: 'workspace-write' }, shell: { default: 'bash' } };
  try {
    const availability = resolveSandboxAvailability(config, { cwd, platform });
    assert.equal(availability.confineAvailable, false);
    assert.equal(availability.hostFallback, false);
    assert.equal(resolveShellContext(config, { cwd, platform }).shell, 'powershell');
    for (const approval_mode of ['review', 'auto', 'full_access']) {
      await assert.rejects(prepareSandboxExecution({
        command: 'Get-Location', config: { ...config, execution: { approval_mode } }, cwd, platform, binShell: 'pwsh',
      }), SandboxUnavailableError);
    }
  } finally {
    __setSandboxProbeTestHooks(null);
  }
});

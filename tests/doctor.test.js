import test from 'node:test';
import assert from 'node:assert/strict';

import { handleDoctor } from '../src/commands/doctor.js';
import {
  checkOsSandboxDoctor,
  describeSandboxDoctorSkip,
  describeSandboxDoctorUnavailable,
  shouldCheckOsSandbox,
} from '../src/core/doctor-sandbox.js';
import { __setSandboxProbeTestHooks } from '../src/core/sandbox-probe.js';

test('shouldCheckOsSandbox follows resolveSandboxPolicy', () => {
  assert.equal(
    shouldCheckOsSandbox({ sandbox: { enabled: false, mode: 'workspace-write' } }),
    false,
  );
  assert.equal(
    shouldCheckOsSandbox({ sandbox: { enabled: 'auto', mode: 'danger-full-access' } }),
    false,
  );
  __setSandboxProbeTestHooks({ osConfineReady: () => true });
  try {
    assert.equal(
      shouldCheckOsSandbox(
        { sandbox: { enabled: 'auto', mode: 'workspace-write', backend: 'os' } },
        { platform: 'darwin' },
      ),
      true,
    );
    assert.equal(
      shouldCheckOsSandbox(
        { sandbox: { enabled: 'auto', mode: 'workspace-write', backend: 'microsandbox' } },
        { platform: 'win32' },
      ),
      true,
    );
  } finally {
    __setSandboxProbeTestHooks(null);
  }
});

test('describeSandboxDoctorSkip explains a disabled sandbox', () => {
  assert.match(
    describeSandboxDoctorSkip({ sandbox: { enabled: false, mode: 'workspace-write' } }),
    /sandbox disabled/,
  );
  assert.match(
    describeSandboxDoctorSkip({ sandbox: { enabled: 'auto', mode: 'danger-full-access' } }),
    /danger-full-access/,
  );
  __setSandboxProbeTestHooks({ osConfineReady: () => true });
  try {
    assert.equal(
      describeSandboxDoctorSkip(
        { sandbox: { enabled: 'auto', mode: 'workspace-write', backend: 'os' } },
        { platform: 'darwin' },
      ),
      '',
    );
  } finally {
    __setSandboxProbeTestHooks(null);
  }
});

test('describeSandboxDoctorUnavailable explains the Windows install step', () => {
  assert.match(
    describeSandboxDoctorUnavailable(
      { sandbox: { enabled: 'auto', mode: 'workspace-write' } },
      { platform: 'win32' },
    ),
    /windows-install/,
  );
});

test('checkOsSandboxDoctor reports each platform backend', async () => {
  const windows = await checkOsSandboxDoctor({
    platform: 'win32',
    inspectWindowsSandboxDepsFn: () => ({ ready: true, errors: [], warnings: [] }),
  });
  assert.equal(windows.ok, true);
  assert.match(windows.reason, /srt-win/);

  const missing = await checkOsSandboxDoctor({
    platform: 'win32',
    inspectWindowsSandboxDepsFn: () => ({ ready: false, errors: ['WFP fence is not installed'] }),
  });
  assert.equal(missing.ok, false);
  assert.match(missing.reason, /WFP fence is not installed/);
  assert.match(missing.reason, /windows-install/);

  const mac = await checkOsSandboxDoctor({
    platform: 'darwin',
    existsSyncFn: (target) => target === '/usr/bin/sandbox-exec',
  });
  assert.equal(mac.ok, true);
  assert.match(mac.reason, /Seatbelt/);

  const linux = await checkOsSandboxDoctor({
    config: { sandbox: { network: 'allow-all' } },
    platform: 'linux',
    linuxBwrapReadyFn: () => false,
    linuxLandlockReadyFn: () => true,
  });
  assert.equal(linux.ok, true);
  assert.match(linux.reason, /Landlock/);
  const linuxDenyNetwork = await checkOsSandboxDoctor({
    platform: 'linux',
    linuxBwrapReadyFn: () => false,
    linuxLandlockReadyFn: () => true,
  });
  assert.equal(linuxDenyNetwork.ok, false);
  assert.match(linuxDenyNetwork.reason, /bubblewrap and socat/);
});

test('handleDoctor skips the OS sandbox when sandbox is disabled', async () => {
  const lines = [];
  process.exitCode = 0;
  try {
    await handleDoctor({
      loadConfigFn: async () => ({
        gateway: { base_url: 'https://example.com/v1', api_key: 'token' },
        sandbox: { enabled: false, mode: 'workspace-write' },
      }),
      checkPathWritableFn: async () => true,
      checkGatewayFn: async () => ({ ok: true, reason: 'reachable' }),
      commandExistsFn: async () => true,
      checkOsSandboxDoctorFn: async () => {
        throw new Error('should not run the OS sandbox doctor when sandbox is disabled');
      },
      writeLine: (line) => lines.push(line),
    });
    assert.match(lines.join('\n'), /\[SKIP\] OS sandbox runtime: sandbox disabled/);
    assert.doesNotMatch(lines.join('\n'), /\[FAIL\] OS sandbox runtime/);
  } finally {
    process.exitCode = 0;
  }
});

test('handleDoctor runs the OS sandbox doctor when sandbox is enabled', async () => {
  const lines = [];
  let ran = false;
  process.exitCode = 0;
  try {
    await handleDoctor({
      loadConfigFn: async () => ({
        gateway: { base_url: 'https://example.com/v1', api_key: 'token' },
        sandbox: { enabled: 'auto', mode: 'workspace-write', backend: 'os' },
      }),
      checkPathWritableFn: async () => true,
      checkGatewayFn: async () => ({ ok: true, reason: 'reachable' }),
      commandExistsFn: async () => true,
      shouldCheckOsSandboxFn: () => true,
      checkOsSandboxDoctorFn: async () => {
        ran = true;
        return { ok: true, reason: 'Windows OS sandbox (srt-win) ready' };
      },
      writeLine: (line) => lines.push(line),
    });
    assert.equal(ran, true);
    assert.match(lines.join('\n'), /\[OK\] OS sandbox runtime: Windows OS sandbox \(srt-win\) ready/);
  } finally {
    process.exitCode = 0;
  }
});

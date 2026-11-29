import fs from 'node:fs';
import { normalizeSandboxNetwork, resolveSandboxPolicy } from './sandbox-policy.js';
import {
  inspectWindowsSandboxDeps,
  linuxBwrapReady,
  linuxLandlockReady,
} from './sandbox-probe.js';

const OPERATIONS_HINT = 'see OPERATIONS.md (OS sandbox setup)';
const WINDOWS_INSTALL_CMD = 'npx @anthropic-ai/sandbox-runtime windows-install';

export function shouldCheckOsSandbox(config = {}, { cwd = process.cwd(), platform = process.platform } = {}) {
  const policy = resolveSandboxPolicy({ config, cwd, platform });
  return policy.enabled || policy.hostFallback === true;
}

export function describeSandboxDoctorSkip(config = {}, { cwd = process.cwd(), platform = process.platform } = {}) {
  const policy = resolveSandboxPolicy({ config, cwd, platform });
  if (!policy.enabled && !policy.hostFallback) {
    const mode = String(config?.sandbox?.mode || policy.mode || '').trim();
    if (mode === 'danger-full-access') {
      return 'sandbox disabled (danger-full-access mode)';
    }
    const enabled = config?.sandbox?.enabled;
    if (enabled === false || enabled === 'false' || enabled === 'off' || enabled === 'never') {
      return 'sandbox disabled (sandbox.enabled=false)';
    }
    return 'sandbox disabled';
  }
  return '';
}

export function describeSandboxDoctorUnavailable(config = {}, { cwd = process.cwd(), platform = process.platform } = {}) {
  const policy = resolveSandboxPolicy({ config, cwd, platform });
  if (policy.platform === 'win32') {
    return `Windows OS sandbox not installed; run \`${WINDOWS_INSTALL_CMD}\` once or set sandbox.enabled false; ${OPERATIONS_HINT}`;
  }
  return `no usable OS sandbox backend; ${OPERATIONS_HINT}`;
}

export async function checkOsSandboxDoctor({
  config = {},
  platform = process.platform,
  inspectWindowsSandboxDepsFn = inspectWindowsSandboxDeps,
  linuxBwrapReadyFn = linuxBwrapReady,
  linuxLandlockReadyFn = linuxLandlockReady,
  existsSyncFn = fs.existsSync,
} = {}) {
  if (platform === 'darwin') {
    if (existsSyncFn('/usr/bin/sandbox-exec')) {
      return { ok: true, reason: 'macOS Seatbelt (/usr/bin/sandbox-exec) ready' };
    }
    return { ok: false, reason: `macOS Seatbelt (/usr/bin/sandbox-exec) not found; ${OPERATIONS_HINT}` };
  }

  if (platform === 'win32') {
    const deps = inspectWindowsSandboxDepsFn({ overridePath: config?.sandbox?.srt_win_path });
    if (deps?.ready) {
      return { ok: true, reason: 'Windows OS sandbox (srt-win) ready' };
    }
    const firstError = String(deps?.errors?.[0] || '').split(/\r?\n/)[0].trim();
    const detail = firstError
      ? `${firstError} — run \`${WINDOWS_INSTALL_CMD}\` once`
      : `Windows OS sandbox not installed — run \`${WINDOWS_INSTALL_CMD}\` once`;
    return { ok: false, reason: `${detail}; ${OPERATIONS_HINT}` };
  }

  if (platform === 'linux') {
    const hasBwrap = Boolean(linuxBwrapReadyFn());
    const hasLandlock = Boolean(linuxLandlockReadyFn());
    if (!hasBwrap && normalizeSandboxNetwork(config?.sandbox?.network) === 'none') {
      return { ok: false, reason: `Linux sandbox.network=none requires bubblewrap and socat; ${OPERATIONS_HINT}` };
    }
    if (hasBwrap && hasLandlock) {
      return { ok: true, reason: 'Linux OS sandbox ready (bubblewrap + Landlock)' };
    }
    if (hasBwrap) {
      return { ok: true, reason: 'Linux OS sandbox ready (bubblewrap)' };
    }
    if (hasLandlock) {
      return { ok: true, reason: 'Linux OS sandbox ready (npm Landlock)' };
    }
    return {
      ok: false,
      reason: `Linux OS sandbox unavailable (neither Landlock nor bubblewrap+socat found); run npm install on Linux or install bubblewrap; ${OPERATIONS_HINT}`,
    };
  }

  return { ok: false, reason: `unsupported sandbox platform (${platform}); ${OPERATIONS_HINT}` };
}

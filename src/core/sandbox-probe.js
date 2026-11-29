import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

export const SANDBOX_BACKENDS = Object.freeze(['auto', 'os']);

let testHooks = null;
let linuxBwrapCache = null;
let linuxLandlockCache = null;
const windowsConfineCache = new Map();

export function __setSandboxProbeTestHooks(hooks = null) {
  testHooks = hooks;
  linuxBwrapCache = null;
  linuxLandlockCache = null;
  resetWindowsSandboxProbe();
}

export function resetWindowsSandboxProbe() {
  windowsConfineCache.clear();
}

export function canUseOsConfine(platform = process.platform) {
  return platform === 'linux' || platform === 'darwin' || platform === 'win32';
}

export function resolveOsSandboxKind(platform = process.platform) {
  if (platform === 'darwin') return 'seatbelt';
  if (platform === 'win32') return 'windows-sandbox';
  if (platform === 'linux') return 'landlock';
  return '';
}

function commandOnPath(name) {
  const probe = process.platform === 'win32' ? 'where' : 'which';
  const result = spawnSync(probe, [name], { stdio: 'ignore', windowsHide: true });
  return result.status === 0;
}

export function linuxLandlockReady() {
  if (typeof testHooks?.linuxLandlockReady === 'function') {
    return Boolean(testHooks.linuxLandlockReady());
  }
  if (linuxLandlockCache !== null) return linuxLandlockCache;
  try {
    const api = require('node-addon-landlock-run');
    const launcher = typeof api.launcherPath === 'function' ? api.launcherPath() : '';
    if (!launcher || !fs.existsSync(launcher)) {
      linuxLandlockCache = false;
      return false;
    }
    const enforcement = typeof api.probe === 'function'
      ? api.probe(launcher, { timeoutMs: 1000 })
      : 'unusable';
    linuxLandlockCache = enforcement !== 'unusable';
    return linuxLandlockCache;
  } catch {
    linuxLandlockCache = false;
    return false;
  }
}

export function linuxBwrapReady() {
  if (typeof testHooks?.linuxBwrapReady === 'function') {
    return Boolean(testHooks.linuxBwrapReady());
  }
  if (linuxBwrapCache !== null) return linuxBwrapCache;
  linuxBwrapCache = commandOnPath('bwrap') && commandOnPath('socat');
  return linuxBwrapCache;
}

function linuxConfineReady() {
  return linuxLandlockReady() || linuxBwrapReady();
}

export function resolveSrtWinBinary({
  platform = process.platform,
  arch = process.arch,
  existsSync = fs.existsSync,
  overridePath = '',
  bundledOnly = false,
} = {}) {
  if (typeof testHooks?.resolveSrtWinBinary === 'function') {
    return testHooks.resolveSrtWinBinary({ platform, arch, overridePath });
  }
  const explicit = bundledOnly ? '' : String(overridePath || process.env.CODEMINI_SRT_WIN_PATH || '').trim();
  if (explicit && existsSync(explicit)) return explicit;
  if (platform !== 'win32') return null;

  const archDir = arch === 'arm64' ? 'arm64' : arch === 'x64' ? 'x64' : '';
  if (!archDir) return null;
  try {
    const pkgPath = require.resolve('@anthropic-ai/sandbox-runtime/package.json');
    const candidate = path.join(path.dirname(pkgPath), 'vendor', 'srt-win', archDir, 'srt-win.exe');
    if (process.versions.electron) {
      const unpacked = candidate.replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
      if (unpacked !== candidate && existsSync(unpacked)) return unpacked;
    }
    return existsSync(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

export function inspectWindowsSandboxDeps({ overridePath = '' } = {}) {
  if (typeof testHooks?.inspectWindowsSandboxDeps === 'function') {
    return testHooks.inspectWindowsSandboxDeps({ overridePath });
  }
  const srtWinPath = resolveSrtWinBinary({ platform: 'win32', overridePath });
  if (!srtWinPath) {
    return {
      ready: false,
      srtWinPath: null,
      errors: ['Bundled srt-win.exe not found. Reinstall @anthropic-ai/sandbox-runtime.'],
      warnings: [],
    };
  }
  try {
    const { checkWindowsSandboxStatus, resolveSrtWin } = require('@anthropic-ai/sandbox-runtime');
    const { user, wfp } = checkWindowsSandboxStatus({ srtWin: resolveSrtWin({ path: srtWinPath }) });
    const errors = [];
    if (!user.provisioned || !user.credPresent) errors.push('Windows sandbox user or credential is missing.');
    if (user.seclogon === 'disabled' || user.seclogon === 'missing') {
      errors.push('Windows Secondary Logon service must be available.');
    }
    if (wfp.state !== 'installed' && wfp.state !== 'cannot-read') {
      errors.push(`Windows sandbox network filter status: ${wfp.state}.`);
    } else if (wfp.allowLoopback === true) {
      errors.push('Windows sandbox is installed with loopback access enabled.');
    }
    return { ready: errors.length === 0, srtWinPath, errors, warnings: [] };
  } catch (error) {
    return {
      ready: false,
      srtWinPath,
      errors: [error instanceof Error ? error.message : String(error)],
      warnings: [],
    };
  }
}

function windowsConfineReady(overridePath) {
  if (typeof testHooks?.windowsConfineReady === 'function') {
    return Boolean(testHooks.windowsConfineReady(overridePath));
  }
  const key = overridePath || process.env.CODEMINI_SRT_WIN_PATH || '';
  if (!windowsConfineCache.has(key)) {
    windowsConfineCache.set(key, inspectWindowsSandboxDeps({ overridePath }).ready);
  }
  return windowsConfineCache.get(key);
}

/** Seatbelt on macOS, Landlock/bubblewrap on Linux, srt-win on Windows. Foreign platforms stay assumed. */
export function osConfineReady(platform = process.platform, { overridePath } = {}) {
  if (typeof testHooks?.osConfineReady === 'function') return Boolean(testHooks.osConfineReady(platform));
  if (!canUseOsConfine(platform)) return false;
  if (platform !== process.platform) return true;
  if (platform === 'darwin') return fs.existsSync('/usr/bin/sandbox-exec');
  if (platform === 'win32') return windowsConfineReady(overridePath);
  return linuxConfineReady();
}

export function normalizeSandboxBackend(value) {
  const raw = String(value || 'auto').trim().toLowerCase();
  if (raw === 'os') return 'os';
  // Legacy 'vm' / 'microsandbox' configs normalize to 'auto' (OS confinement).
  return 'auto';
}

export function inspectSandboxAvailability({
  platform = process.platform,
  arch = process.arch,
  preferred = 'auto',
  overridePath,
} = {}) {
  const backend = selectSandboxBackend({ preferred, platform, arch, overridePath });
  return {
    backend,
    os: backend === 'os',
    osKind: backend === 'os' ? resolveOsSandboxKind(platform) : '',
    confineAvailable: backend !== 'none',
    platform,
  };
}

export function selectSandboxBackend({
  preferred = 'auto',
  platform = process.platform,
  overridePath,
} = {}) {
  normalizeSandboxBackend(preferred);
  if (osConfineReady(platform, { overridePath })) return 'os';
  return 'none';
}

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import {
  resolveSandboxPolicy,
  writableRootsForMode,
  readonlySandboxRoots,
  normalizeSandboxNetwork,
  normalizeSandboxPowerShellVersion,
} from './sandbox-policy.js';
import { linuxBwrapReady, linuxLandlockReady, resolveSrtWinBinary } from './sandbox-probe.js';
import { SandboxUnavailableError } from './sandbox-errors.js';
import { getStoreInstallation, prepareWindowsStorePowerShell } from './windows-store-powershell.js';
import { probeWindowsPowerShellVersion } from './shell.js';

const require = createRequire(import.meta.url);
const execFileAsync = promisify(execFile);

let initializedKey = '';
let initializedManager = null;
let landlockVerdict = null;
let windowsGitBashPath;
let testHooks = null;

/** Test-only: inject SandboxManager-like API or reset caches. */
export function __setSandboxOsTestHooks(hooks = null) {
  testHooks = hooks;
  initializedKey = '';
  initializedManager = null;
  landlockVerdict = null;
  windowsGitBashPath = undefined;
}

export async function closeOsSandbox() {
  const manager = initializedManager;
  initializedManager = null;
  initializedKey = '';
  if (manager && typeof manager.reset === 'function') {
    await manager.reset().catch(() => {});
  }
}

process.on('beforeExit', () => {
  void closeOsSandbox().catch(() => {});
});

function landlockApi() {
  if (testHooks?.Landlock) return testHooks.Landlock;
  try {
    return require('node-addon-landlock-run');
  } catch {
    return {
      grantArgs: () => [],
      launcherPath: () => '',
      probe: () => 'unusable',
    };
  }
}

function ensureLandlock(policy) {
  if (!landlockVerdict) {
    const api = landlockApi();
    const launcher = api.launcherPath();
    const enforcement = api.probe(launcher, { timeoutMs: 5000 });
    landlockVerdict = { api, launcher, enforcement };
  }
  if (landlockVerdict.enforcement === 'unusable') {
    throw new SandboxUnavailableError(
      `sandbox mode "${policy.mode}" is requested but the npm-installed Landlock launcher or this Linux kernel is unavailable; refusing to run unconfined. Run npm install in this Linux environment.`,
      { mode: policy.mode },
    );
  }
  return landlockVerdict;
}

function buildLandlockSpawn(policy, command, binShell) {
  const { api, launcher, enforcement } = ensureLandlock(policy);
  const readWrite = ['/dev/null'];
  if (policy.mode === 'workspace-write') {
    readWrite.push(...(writableRootsForMode(policy) || []));
  }
  const shell = binShell || 'bash';
  const shellArgs = shell === 'pwsh'
    ? ['-NoLogo', '-NoProfile', '-Command', String(command || '')]
    : ['-lc', String(command || '')];
  return {
    executable: launcher,
    args: [...api.grantArgs({ readOnly: ['/'], readWrite }), '--', shell, ...shellArgs],
    enforcement,
  };
}

function sameWinPath(a, b) {
  return String(a || '').replace(/[\\/]+$/, '').toLowerCase()
    === String(b || '').replace(/[\\/]+$/, '').toLowerCase();
}

function filterWindowsAllowWrite(roots = []) {
  const hostTmp = path.resolve(os.tmpdir());
  let hostTmpReal = hostTmp;
  try {
    hostTmpReal = fs.realpathSync(hostTmp);
  } catch {}
  // srt-win refuses granting the caller's %LOCALAPPDATA%\Temp directly because
  // it would expose every host temp file; the srt-sandbox user already owns an
  // isolated writable %TEMP%/%TMP%.
  return roots.filter((entry) => !sameWinPath(entry, hostTmp) && !sameWinPath(entry, hostTmpReal));
}

function findWindowsPwsh() {
  if (typeof testHooks?.findWindowsPwsh === 'function') return testHooks.findWindowsPwsh() || '';
  const programFiles = [process.env.ProgramW6432, process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean);
  return programFiles
    .map((dir) => path.win32.join(dir, 'PowerShell', '7', 'pwsh.exe'))
    .find((exe) => path.win32.isAbsolute(exe) && fs.existsSync(exe)) || '';
}

function windowsPowerShellPath() {
  return path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

async function readPowerShellVersion(executable, prefix) {
  try {
    const { stdout } = await execFileAsync(executable,
      ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.ToString()'],
      { windowsHide: true, timeout: 5000 });
    const version = stdout.trim();
    if (/^\d+\.\d+(?:\.\d+){0,2}$/.test(version) && version.startsWith(prefix)) return version;
  } catch {}
  return '';
}

export async function detectWindowsSandboxPowerShellVersions() {
  if (process.platform !== 'win32') return [];
  const msi = findWindowsPwsh();
  const [legacyVersion, modern] = await Promise.all([
    readPowerShellVersion(windowsPowerShellPath(), '5.1'),
    msi ? readPowerShellVersion(msi, '7.').then((version) => ({ version, source: 'msi' }))
      : getStoreInstallation().then((location) => ({
        version: path.win32.basename(location).split('_')[1]?.replace(/\.0$/, '') || '',
        source: 'store',
      })),
  ]);
  return [
    ...(modern.version ? [{ value: '7', ...modern }] : []),
    ...(legacyVersion ? [{ value: '5.1', version: legacyVersion, source: 'windows' }] : []),
  ];
}

function findWindowsGitBash() {
  if (typeof testHooks?.findWindowsGitBash === 'function') {
    return testHooks.findWindowsGitBash() || '';
  }
  if (windowsGitBashPath !== undefined) return windowsGitBashPath;
  if (process.platform !== 'win32') {
    windowsGitBashPath = '';
    return '';
  }
  const candidates = [
    path.win32.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'bin', 'bash.exe'),
    path.win32.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Git', 'bin', 'bash.exe'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      windowsGitBashPath = candidate;
      return candidate;
    }
  }
  try {
    const result = spawnSync('where.exe', ['bash.exe'], { encoding: 'utf8', windowsHide: true });
    if (result.status === 0) {
      const found = String(result.stdout || '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line && !/\\system32\\bash\.exe$/i.test(line) && fs.existsSync(line));
      if (found) {
        windowsGitBashPath = found;
        return found;
      }
    }
  } catch {}
  windowsGitBashPath = '';
  return '';
}

export function resolveWindowsSrtBinShell(binShell, powerShellVersion = 'auto') {
  const raw = String(binShell || '').trim();
  if (path.win32.isAbsolute(raw)) return raw;
  const lower = raw.toLowerCase();
  if (lower === 'cmd' || lower === 'cmd.exe') return 'cmd';
  if (lower === 'bash' || lower === 'bash.exe' || lower === 'sh' || lower === 'sh.exe') {
    const gitBash = findWindowsGitBash();
    if (gitBash) return gitBash;
  }
  if (powerShellVersion === '5.1') return 'powershell';
  return findWindowsPwsh() || 'powershell';
}

function selectWindowsSandboxShell(binShell, config) {
  const requested = normalizeSandboxPowerShellVersion(config?.sandbox?.powershell_version);
  const hasLegacy = process.platform !== 'win32' || fs.existsSync(windowsPowerShellPath());
  const preference = requested === '5.1' && !hasLegacy ? 'auto' : requested;
  const executable = resolveWindowsSrtBinShell(binShell, preference);
  return { executable, hasLegacy, mayUseStore: executable === 'powershell' && preference !== '5.1' };
}

async function resolveWindowsSandboxShell(binShell, config, policy, abortSignal) {
  const { executable, hasLegacy, mayUseStore } = selectWindowsSandboxShell(binShell, config);
  if (mayUseStore) {
    abortSignal?.throwIfAborted();
    const prepareStoreShell = testHooks?.prepareWindowsStorePowerShell ?? prepareWindowsStorePowerShell;
    const storeShell = await prepareStoreShell(policy);
    abortSignal?.throwIfAborted();
    if (storeShell) return { executable: storeShell, readRoot: path.win32.dirname(storeShell) };
  }
  if (executable === 'powershell' && !hasLegacy) {
    throw new Error('No supported PowerShell installation was found for the Windows sandbox.');
  }
  return { executable };
}

export async function describeWindowsSandboxPowerShell(config, policy) {
  try {
    const { executable } = await resolveWindowsSandboxShell('powershell', config, policy);
    const legacy = executable === 'powershell';
    const probe = testHooks?.probeWindowsPowerShellVersion ?? probeWindowsPowerShellVersion;
    const version = probe(legacy ? windowsPowerShellPath() : executable);
    return legacy ? `Windows PowerShell ${version || '5.1'}` : `PowerShell ${version || '7'}`;
  } catch {
    return 'unknown. Use syntax compatible with Windows PowerShell 5.1';
  }
}

function commandForWindowsSandbox(command, binShell) {
  const shellName = path.win32.basename(binShell).toLowerCase().replace(/\.exe$/, '');
  if (!['powershell', 'pwsh'].includes(shellName)) return command;
  // PowerShell's provider can be unable to resolve the host profile's
  // ancestors even when srt-win has already set a usable process directory.
  // Capture the last command's status inside the script block. PowerShell's
  // outer invocation can otherwise report success after a nonterminating error.
  const encoded = Buffer.from(command, 'utf8').toString('base64');
  return `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding = [Console]::OutputEncoding
try {
  Set-Location -LiteralPath ([System.Environment]::CurrentDirectory) -ErrorAction Stop
} catch {
  try {
    New-PSDrive -Name CodeminiWorkspace -PSProvider FileSystem -Root ([System.Environment]::CurrentDirectory) -ErrorAction Stop | Out-Null
    Set-Location -LiteralPath 'CodeminiWorkspace:\\' -ErrorAction Stop
    # Node's default entry point and module resolution walks the inaccessible host ancestors.
    $env:NODE_OPTIONS = ('{0} --preserve-symlinks --preserve-symlinks-main' -f $env:NODE_OPTIONS).Trim()
  } catch {
    Write-Error -ErrorRecord $_
    exit 1
  }
}
$global:LASTEXITCODE = 0
$codeminiCommandText = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${encoded}'))
$codeminiExitStatus = @'
if (-not $?) {
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  exit 1
}
'@
try {
  $codeminiLineBreak = [System.Environment]::NewLine
  $codeminiCommandBlock = [scriptblock]::Create($codeminiCommandText + $codeminiLineBreak + $codeminiLineBreak + $codeminiExitStatus)
} catch {
  Write-Error -ErrorRecord $_
  exit 1
}
& $codeminiCommandBlock`;
}

export function buildSrtConfig(policy, config = {}) {
  const rawAllowWrite =
    policy.mode === 'read-only'
      ? []
      : (writableRootsForMode(policy) || []).filter(Boolean);
  const allowWrite = policy.platform === 'win32'
    ? filterWindowsAllowWrite(rawAllowWrite)
    : rawAllowWrite;
  const allowRead = policy.platform === 'win32'
    ? [policy.workspaceRoot, ...readonlySandboxRoots(policy)].filter(Boolean)
    : [];

  const denyAllNetwork = normalizeSandboxNetwork(config?.sandbox?.network) === 'none';

  const configDoc = {
    network: {
      allowedDomains: [],
      deniedDomains: [],
      strictAllowlist: denyAllNetwork,
    },
    filesystem: {
      allowWrite,
      denyWrite: [],
      denyRead: [],
      allowRead,
    },
  };

  if (policy.platform === 'win32') {
    const srtWinPath = resolveSrtWinBinary({
      platform: 'win32',
      overridePath: config?.sandbox?.srt_win_path,
    });
    if (srtWinPath) {
      configDoc.windows = {
        srtWin: { path: srtWinPath },
      };
    }
  }

  const binary = policy.platform === 'win32' ? 'rg.exe' : 'rg';
  try {
    configDoc.ripgrep = {
      command: require.resolve(`@vscode/ripgrep-${policy.platform}-${process.arch}/bin/${binary}`),
    };
  } catch {}

  return configDoc;
}

async function loadSandboxManager() {
  if (testHooks?.SandboxManager) return testHooks.SandboxManager;
  const mod = await import('@anthropic-ai/sandbox-runtime');
  return mod.SandboxManager;
}

async function ensureInitialized(policy, config = {}) {
  const SandboxManager = await loadSandboxManager();
  const key = `${policy.platform}|${policy.mode}|${policy.workspaceRoot}|${normalizeSandboxNetwork(config?.sandbox?.network)}`;
  if (initializedKey === key && SandboxManager.isSandboxingEnabled?.()) {
    return SandboxManager;
  }
  const runtimeConfig = buildSrtConfig(policy, config);
  try {
    await SandboxManager.initialize(runtimeConfig, async () => normalizeSandboxNetwork(config?.sandbox?.network) !== 'none');
  } catch (error) {
    throw new SandboxUnavailableError(
      `sandbox mode "${policy.mode}" is requested but sandbox-runtime failed to initialize; refusing to run the command unconfined. ${error instanceof Error ? error.message : String(error)}`,
      { cause: error, mode: policy.mode },
    );
  }
  if (typeof SandboxManager.isSupportedPlatform === 'function' && !SandboxManager.isSupportedPlatform()) {
    throw new SandboxUnavailableError(
      `sandbox mode "${policy.mode}" is requested but this platform has no usable sandbox backend; refusing to run unconfined.`,
      { mode: policy.mode },
    );
  }
  initializedKey = key;
  initializedManager = SandboxManager;
  return SandboxManager;
}

/**
 * Wrap a shell command for spawn under OS confinement (macOS Seatbelt,
 * Linux bubblewrap/Landlock, Windows srt-win).
 */
export async function wrapShellCommandForSandbox({
  command,
  config,
  cwd,
  platform = process.platform,
  binShell,
  abortSignal,
  mode,
} = {}) {
  const policy = resolveSandboxPolicy({ config, cwd, platform, mode });
  if (!policy.enabled || policy.mode === 'danger-full-access') {
    return { command: String(command || ''), wrapped: false, policy };
  }

  const networkAllowAll = normalizeSandboxNetwork(config?.sandbox?.network) === 'allow-all';
  if (platform === 'linux') {
    const hasBwrap = testHooks?.linuxBwrapReady?.() ?? (Boolean(testHooks?.SandboxManager) || linuxBwrapReady());
    if (networkAllowAll && (!hasBwrap || testHooks?.Landlock || linuxLandlockReady())) {
      const spawnSpec = buildLandlockSpawn(policy, command, binShell);
      return {
        command: String(command || ''),
        executable: spawnSpec.executable,
        args: spawnSpec.args,
        enforcement: spawnSpec.enforcement,
        wrapped: true,
        policy: { ...policy, backend: 'os' },
      };
    }
    if (!hasBwrap) {
      throw new SandboxUnavailableError(
        'sandbox.network=none on Linux requires bubblewrap and socat. Landlock in this installation only restricts filesystem access.',
        { mode: policy.mode },
      );
    }
  }

  const runtimeConfig = buildSrtConfig(policy, config);
  if (platform === 'win32' || (platform === 'linux' && networkAllowAll)
      || config?.sandbox?.network_isolated === true) {
    // Windows grants are session-scoped; a private host keeps each command's
    // ACLs and network policy separate from commands in other worktrees.
    const rawCommand = String(command || '');
    let resolvedShell = binShell || 'bash';
    if (platform === 'win32') {
      const { executable, readRoot } = await resolveWindowsSandboxShell(binShell, config, policy, abortSignal);
      resolvedShell = executable;
      if (readRoot) runtimeConfig.filesystem.allowRead.push(readRoot);
    }
    return {
      command: rawCommand,
      executable: process.execPath,
      args: [
        fileURLToPath(new URL('./sandbox-os-command-host.js', import.meta.url)),
        JSON.stringify({
          command: platform === 'win32' ? commandForWindowsSandbox(rawCommand, resolvedShell) : rawCommand,
          cwd: cwd || policy.workspaceRoot,
          binShell: resolvedShell,
          runtimeConfig,
          networkAllowAll,
        }),
      ],
      wrapped: true,
      policy: { ...policy, backend: 'os' },
    };
  }

  const SandboxManager = await ensureInitialized(policy, config);
  try {
    const wrapped = await SandboxManager.wrapWithSandbox(
      String(command || ''),
      binShell,
      runtimeConfig,
      abortSignal,
    );
    return {
      command: String(wrapped || command || ''),
      wrapped: true,
      policy: { ...policy, backend: 'os' },
    };
  } catch (error) {
    if (error instanceof SandboxUnavailableError) throw error;
    throw new SandboxUnavailableError(
      `sandbox mode "${policy.mode}" is requested but wrapWithSandbox failed; refusing to run unconfined. ${error instanceof Error ? error.message : String(error)}`,
      { cause: error, mode: policy.mode },
    );
  }
}

export async function annotateSandboxStderrAsync(command, stderr) {
  if (testHooks?.annotateStderr) {
    return testHooks.annotateStderr(command, stderr);
  }
  if (process.platform === 'win32') {
    const tlsError = /SEC_E_NO_CREDENTIALS|0x8009030e|The SSL connection could not be established|SSL\/TLS (?:secure channel|安全通道)/i.test(stderr);
    const webRequestAuthError = /\bInvoke-(?:WebRequest|RestMethod)\b/i.test(command)
      && /https:\/\//i.test(command) && /Authentication failed, see inner exception/i.test(stderr);
    if (tlsError || webRequestAuthError) {
      return `${stderr.trimEnd()}\n[Windows TLS: Schannel clients such as PowerShell web requests can fail under the restricted token even with sandbox networking enabled. To check connectivity independently, use a current Node.js fetch or Python urllib with certificate verification enabled.]`;
    }
  }
  if (process.platform !== 'darwin') return stderr;
  try {
    const SandboxManager = await loadSandboxManager();
    if (typeof SandboxManager.annotateStderrWithSandboxFailures === 'function') {
      return SandboxManager.annotateStderrWithSandboxFailures(command, stderr);
    }
  } catch {}
  return stderr;
}

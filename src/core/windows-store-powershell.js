import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getBaseConfigDir } from './paths.js';
import { writableRootsForMode } from './sandbox-policy.js';

const run = promisify(execFile);
const powershellPackage = /^Microsoft\.PowerShell_7(?:\.\d+){3}_(?:x64|x86|arm64)__8wekyb3d8bbwe$/i;
let storeProbe;

async function queryStoreInstallation() {
  const windows = process.env.SystemRoot || 'C:\\Windows';
  const powershell = path.join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    const { stdout } = await run(powershell, ['-NoProfile', '-NonInteractive', '-Command',
      '(Get-AppxPackage -Name Microsoft.PowerShell | Sort-Object Version -Descending | Select-Object -First 1).InstallLocation'],
    { windowsHide: true, timeout: 5000 });
    const location = stdout.trim();
    const programDirs = [process.env.ProgramW6432, process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean);
    const storeRoot = path.dirname(location).toLowerCase();
    if (path.isAbsolute(location) && powershellPackage.test(path.basename(location))
      && programDirs.some((dir) => path.join(dir, 'WindowsApps').toLowerCase() === storeRoot)) {
      await fs.access(path.join(location, 'pwsh.exe'));
      return location;
    }
  } catch {}
  return '';
}

export function getStoreInstallation() {
  if (!storeProbe || storeProbe.expires <= Date.now()) {
    storeProbe = { expires: Date.now() + 60_000, pending: queryStoreInstallation() };
  }
  return storeProbe.pending;
}

function containsPath(root, target) {
  const relative = path.relative(root, target);
  return !relative || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

async function cachedExecutable(directory) {
  try {
    if (!(await fs.lstat(directory)).isDirectory()) return '';
    const executable = path.join(directory, 'pwsh.exe');
    if ((await fs.lstat(executable)).isFile()) return executable;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return '';
}

export async function prepareWindowsStorePowerShell(policy) {
  if (process.platform !== 'win32') return '';
  const source = await getStoreInstallation();
  if (!source) return '';

  const cache = path.resolve(getBaseConfigDir(), 'shell-runtimes', 'powershell');
  await fs.mkdir(cache, { recursive: true });
  const root = await fs.realpath(cache);
  const directory = path.join(root, path.basename(source));
  for (const writable of writableRootsForMode({ ...policy, mode: 'workspace-write' })) {
    const resolved = await fs.realpath(writable).catch(() => path.resolve(writable));
    if (containsPath(resolved, directory) || containsPath(directory, resolved)) return '';
  }

  const cached = await cachedExecutable(directory);
  if (cached) return cached;

  // Publish the full package atomically so concurrent Codemini processes never
  // launch a partially copied runtime. Only the sandbox's read ACL is granted.
  const staging = await fs.realpath(await fs.mkdtemp(path.join(root, 'stage-')));
  if (path.dirname(staging).toLowerCase() !== root.toLowerCase()) {
    throw new Error('PowerShell staging directory resolved outside its cache');
  }
  try {
    const copy = path.join(staging, 'install');
    await fs.cp(source, copy, { recursive: true, force: false, errorOnExist: true });
    try {
      await fs.rename(copy, directory);
    } catch (error) {
      if (!(await cachedExecutable(directory))) throw error;
    }
    return path.join(directory, 'pwsh.exe');
  } finally {
    await fs.rm(staging, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}

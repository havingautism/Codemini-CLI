// Own both the SRT manager and its child for the lifetime of one command.
import { spawn } from 'node:child_process';
import { SandboxManager } from '@anthropic-ai/sandbox-runtime';
import { resolveShell } from './shell.js';

const input = JSON.parse(process.argv[2]);
const isWin = process.platform === 'win32';
let child;
let stopped = false;
let killTimer;

function terminate(signal = 'SIGTERM') {
  stopped = true;
  if (!child?.pid) return;
  if (isWin) {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      }).unref();
    } catch {
      try { child.kill(); } catch {}
    }
    return;
  }
  try { process.kill(-child.pid, signal); } catch { child.kill(signal); }
}

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  terminate(signal);
  killTimer = setTimeout(() => terminate('SIGKILL'), 1000);
});

try {
  await SandboxManager.initialize(input.runtimeConfig, async () => input.networkAllowAll === true && !stopped);
  if (stopped) throw new Error('Command stopped before dispatch');
  if (isWin) {
    const { argv, env } = await SandboxManager.wrapWithSandboxArgv(
      input.command,
      input.binShell,
      undefined,
      undefined,
      input.cwd || process.cwd(),
    );
    if (stopped) throw new Error('Command stopped before dispatch');
    child = spawn(argv[0], argv.slice(1), {
      cwd: input.cwd || process.cwd(),
      env,
      stdio: 'inherit',
    });
  } else {
    const command = await SandboxManager.wrapWithSandbox(input.command, input.binShell);
    if (stopped) throw new Error('Command stopped before dispatch');
    const shell = resolveShell(input.binShell === 'pwsh' ? 'powershell' : 'bash');
    child = spawn(shell.command, [...shell.args, command], {
      cwd: input.cwd || process.cwd(),
      stdio: 'inherit',
      detached: true,
    });
  }
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => resolve(code ?? 1));
  });
  process.exitCode = code;
} catch (error) {
  console.error(`[sandbox: ${error.message || error}]`);
  process.exitCode = 1;
} finally {
  clearTimeout(killTimer);
  if (child && child.exitCode === null && child.signalCode === null) terminate('SIGKILL');
  await SandboxManager.reset().catch(() => {});
}

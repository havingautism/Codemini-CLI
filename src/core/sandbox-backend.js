import { spawn } from 'node:child_process';
import { resolveSandboxPolicy } from './sandbox-policy.js';
import { SandboxUnavailableError } from './sandbox-errors.js';
import { wrapShellCommandForSandbox } from './sandbox-os.js';

export { SandboxUnavailableError };

function unavailableError(policy, extra = '') {
  const suffix = extra ? ` ${extra}` : '';
  return new SandboxUnavailableError(
    `sandbox mode "${policy?.mode || 'workspace-write'}" is requested but no usable sandbox backend is available; refusing to run unconfined.${suffix}`,
    { mode: policy?.mode || '' },
  );
}

async function prepareOsExecution({
  command,
  config,
  cwd,
  platform = process.platform,
  binShell,
  abortSignal,
  mode,
} = {}) {
  const wrap = await wrapShellCommandForSandbox({
    command,
    config,
    cwd,
    platform,
    binShell,
    abortSignal,
    mode,
  });
  if (!wrap.wrapped) {
    throw unavailableError(wrap.policy, 'OS confinement could not wrap the command.');
  }
  return {
    kind: 'os',
    policy: wrap.policy,
    command: wrap.command,
    executable: wrap.executable || '',
    args: wrap.args || null,
    env: wrap.env || undefined,
    wrapped: true,
  };
}

export async function prepareSandboxExecution({
  command,
  config,
  cwd,
  platform = process.platform,
  binShell,
  abortSignal,
  mode,
} = {}) {
  const policy = resolveSandboxPolicy({ config, cwd, platform, mode });
  if (!policy.enabled) {
    return { kind: 'host', policy, wrapped: false };
  }

  if (policy.backend === 'os') {
    return prepareOsExecution({ command, config, cwd, platform, binShell, abortSignal, mode });
  }

  throw unavailableError(
    policy,
    platform === 'win32'
      ? ' Run `npx @anthropic-ai/sandbox-runtime windows-install` once to enable the Windows OS sandbox, or choose full system access to run in PowerShell on the host.'
      : '',
  );
}

export function spawnPreparedSandbox({
  prepared,
  shellSpec,
  shellCommand,
  cwd,
}) {
  if (prepared?.kind === 'os' && prepared.executable) {
    return spawn(prepared.executable, prepared.args || [], {
      cwd,
      ...(prepared.env ? { env: prepared.env } : {}),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }
  if (prepared?.kind === 'os' && prepared.command) {
    return spawn(prepared.command, {
      cwd,
      ...(prepared.env ? { env: prepared.env } : {}),
      shell: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }
  return spawn(shellSpec.command, [...shellSpec.args, shellCommand], {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

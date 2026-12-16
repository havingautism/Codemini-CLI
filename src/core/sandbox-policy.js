import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getBaseConfigDir, getSessionsDir, getSkillsDir, getUploadsDir } from './paths.js';
import { inspectSandboxAvailability, selectSandboxBackend } from './sandbox-probe.js';
import { crewGitWritableRoots } from './crew-worktree.js';

export const SANDBOX_MODES = Object.freeze([
  'read-only',
  'workspace-write',
  'danger-full-access',
]);

const SANDBOX_SESSION = Symbol('sandbox session');

// Bind the runtime-owned session, never a value loaded from config or tool args.
export function withSandboxSession(config, sessionId) {
  return { ...config, [SANDBOX_SESSION]: sessionId };
}

/** Network access must be explicitly enabled. */
export function normalizeSandboxNetwork(value) {
  return String(value || '').trim().toLowerCase().replace(/_/g, '-') === 'allow-all' ? 'allow-all' : 'none';
}

export function normalizeSandboxPowerShellVersion(value) {
  const version = String(value ?? '').trim();
  return version === '7' || version === '5.1' ? version : 'auto';
}

export function normalizeSandboxMode(value, { platform = process.platform } = {}) {
  const raw = String(value || '').trim().toLowerCase().replace(/_/g, '-');
  if (SANDBOX_MODES.includes(raw)) return raw;
  return 'workspace-write';
}

export function isSandboxEnabled(config = {}, { platform = process.platform } = {}) {
  const raw = config?.sandbox?.enabled;
  if (raw === false || raw === 'false' || raw === 'off' || raw === 'never') return false;
  if (raw === true || raw === 'true' || raw === 'on' || raw === 'always') return true;
  // auto / unset
  return true;
}

export function isOsSandbox(policy) {
  return Boolean(policy?.enabled && policy.backend === 'os');
}

export function requiresSandboxNetworkGrant(policy, config) {
  return isOsSandbox(policy) && normalizeSandboxNetwork(config?.sandbox?.network) === 'none';
}

export function describeOsSandbox(platform) {
  if (platform === 'darwin') return 'Seatbelt';
  if (platform === 'win32') return 'Windows Sandbox (srt-win)';
  return 'bubblewrap/Landlock';
}

function sandboxBackendOptions(config, platform) {
  return {
    preferred: config?.sandbox?.backend,
    overridePath: config?.sandbox?.srt_win_path,
    platform,
  };
}

export function resolveSandboxAvailability(config = {}, {
  cwd = process.cwd(),
  platform = process.platform,
  policy = resolveSandboxPolicy({ config, cwd, platform }),
} = {}) {
  return {
    ...inspectSandboxAvailability(sandboxBackendOptions(config, platform)),
    mode: policy.mode,
    hostFallback: policy.hostFallback === true,
  };
}

/**
 * Resolve per-call sandbox policy. `backend` is os | none.
 */
export function resolveSandboxPolicy({
  config = {},
  cwd = process.cwd(),
  platform = process.platform,
  mode: modeOverride,
} = {}) {
  const enabled = isSandboxEnabled(config, { platform });
  const workspaceRoot = path.resolve(
    String(config?.sandbox?.workspace_root || cwd || process.cwd()),
  );
  const sessionScope = config?.[SANDBOX_SESSION] ? { sessionId: config[SANDBOX_SESSION] } : {};
  if (!enabled) {
    return {
      enabled: false,
      mode: 'danger-full-access',
      backend: 'none',
      workspaceRoot,
      platform,
      ...sessionScope,
    };
  }
  const mode = normalizeSandboxMode(
    modeOverride ?? config?.sandbox?.mode,
    { platform },
  );
  if (mode === 'danger-full-access') {
    return {
      enabled: false,
      mode,
      backend: 'none',
      workspaceRoot,
      platform,
      ...sessionScope,
    };
  }
  const backend = selectSandboxBackend(sandboxBackendOptions(config, platform));
  return {
    enabled: true,
    mode,
    backend,
    workspaceRoot,
    platform,
    ...sessionScope,
  };
}

export function validateSandboxEscalationArgs(
  args = {},
  {
    config = {},
    cwd = process.cwd(),
    platform = process.platform,
  } = {},
) {
  const hasMode = args?.sandbox_permissions !== undefined;
  const hasJustification = args?.justification !== undefined;
  if (hasMode !== hasJustification) {
    throw new Error(
      hasMode
        ? 'sandbox_permissions requires a justification'
        : 'justification is only valid together with sandbox_permissions',
    );
  }
  if (!hasMode) return null;

  const justification = String(args.justification || '').trim();
  if (!justification) throw new Error('justification must be a non-empty sentence');

  const rawMode = String(args.sandbox_permissions || '').trim().toLowerCase().replace(/_/g, '-');
  if (!['workspace-write', 'danger-full-access'].includes(rawMode)) {
    throw new Error(`invalid sandbox_permissions: ${args.sandbox_permissions}`);
  }
  const current = resolveSandboxPolicy({ config, cwd, platform });
  if (!current.enabled) {
    throw new Error('sandbox_permissions is not available without a confining sandbox');
  }
  if (SANDBOX_MODES.indexOf(rawMode) <= SANDBOX_MODES.indexOf(current.mode)) {
    throw new Error(
      `sandbox_permissions "${rawMode}" must be strictly wider than current mode "${current.mode}"`,
    );
  }
  return {
    mode: rawMode,
    justification,
    policy: resolveSandboxPolicy({ config, cwd, platform, mode: rawMode }),
  };
}

export function writableRootsForMode(policy) {
  const mode = policy?.mode || 'danger-full-access';
  if (mode === 'danger-full-access') return null; // unrestricted
  if (mode === 'read-only') return [];
  const roots = [path.resolve(policy.workspaceRoot || process.cwd())];
  const tmp = path.resolve(os.tmpdir());
  const realTmp = realOrResolved(tmp);
  const appDir = realOrResolved(getBaseConfigDir());
  // A broad temp grant must not cover the app store when CODEMINI_GLOBAL_DIR
  // is itself under the system temp directory.
  if (!pathUnderRoot(appDir, realTmp)) {
    if (!roots.includes(realTmp)) roots.push(realTmp);
    if (!roots.includes(tmp)) roots.push(tmp);
  }
  const artifactRoot = sessionAppRoots(policy).artifacts;
  if (artifactRoot && !roots.includes(artifactRoot)) roots.push(artifactRoot);
  // Crew worktrees are not a separate git repo: commit writes the parent
  // objects/worktree gitdir/crew refs. Do not grant the parent checkout,
  // hooks, or config.
  for (const extra of crewGitWritableRoots(policy.workspaceRoot)) {
    if (extra && !roots.includes(extra)) roots.push(extra);
  }
  return roots;
}

function realOrResolved(dir) {
  try {
    return fs.realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
}

export function sessionAppRoots(policy = {}) {
  const id = policy.sessionId;
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,127}$/.test(id)) return {};
  const appDir = realOrResolved(getBaseConfigDir());
  const scoped = (base) => {
    const requested = path.join(base, id);
    const expected = path.join(appDir, path.basename(base), id);
    try {
      const actual = fs.realpathSync(requested);
      // Never mount a symlink to a different session or outside the app store.
      if (!path.relative(expected, actual) && fs.statSync(actual).isDirectory()) {
        return { actual, requested };
      }
    } catch {
      // The app creates these directories as needed.
    }
    return {};
  };
  const artifacts = scoped(getSessionsDir());
  const uploads = scoped(getUploadsDir());
  return {
    artifacts: artifacts.actual,
    uploads: uploads.actual,
    shellPaths: [...new Set([artifacts.actual, artifacts.requested, uploads.actual, uploads.requested].filter(Boolean))],
  };
}

// Only individual files in the runtime's own output and upload directories
// qualify. A link must not turn another directory into session data.
export function isSessionReadFile(config, target) {
  const sessionId = config?.[SANDBOX_SESSION];
  if (!sessionId) return false;
  const { artifacts, uploads } = sessionAppRoots({ sessionId });
  const parent = path.dirname(target);
  const name = path.basename(target);
  let expected;
  if (artifacts && name.endsWith('.txt') && (
    !path.relative(path.join(artifacts, 'tool-results'), parent)
    || !path.relative(path.join(getSessionsDir(), sessionId, 'tool-results'), parent)
  )) {
    expected = path.join(artifacts, 'tool-results', name);
  } else if (uploads && (!path.relative(uploads, parent) || !path.relative(path.join(getUploadsDir(), sessionId), parent))) {
    expected = path.join(uploads, name);
  } else {
    return false;
  }
  try {
    return !path.relative(expected, fs.realpathSync(target)) && fs.lstatSync(target).isFile();
  } catch {
    return false;
  }
}

/** Additional read roots on backends that require an explicit read allowlist. */
export function readonlySandboxRoots(policy = {}) {
  const workspace = path.resolve(policy.workspaceRoot || process.cwd());
  const { artifacts, uploads } = sessionAppRoots(policy);
  return [path.resolve(getSkillsDir()), artifacts, uploads].filter(
    (dir) => dir && !pathUnderRoot(dir, workspace),
  );
}

function pathUnderRoot(targetAbs, rootAbs) {
  const rel = path.relative(rootAbs, targetAbs);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * In-process fs fence for sandbox modes. Returns null if allowed,
 * or an error message string if denied.
 */
export function assertSandboxWriteAllowed(targetPath, policy) {
  if (!policy || !policy.enabled) return null;
  if (policy.mode === 'danger-full-access') return null;

  let resolved;
  try {
    resolved = path.resolve(String(targetPath || ''));
  } catch {
    return `[sandbox: file access denied under ${policy.mode} mode]`;
  }

  if (policy.mode === 'read-only') {
    return `[sandbox: file access denied under read-only mode]`;
  }

  const roots = writableRootsForMode(policy) || [];
  for (const root of roots) {
    let rootReal = root;
    try {
      rootReal = fs.realpathSync(root);
    } catch {}
    let targetReal = resolved;
    try {
      // Prefer realpath of existing path or its nearest existing ancestor.
      let cursor = resolved;
      while (cursor && cursor !== path.dirname(cursor)) {
        try {
          if (fs.existsSync(cursor)) {
            targetReal = path.join(
              fs.realpathSync(cursor),
              path.relative(cursor, resolved),
            );
            break;
          }
        } catch {
          break;
        }
        cursor = path.dirname(cursor);
      }
    } catch {}
    if (pathUnderRoot(targetReal, rootReal) || pathUnderRoot(resolved, root)) {
      return null;
    }
  }
  return `[sandbox: file access denied under workspace-write mode]`;
}

import path from 'node:path';
import { getReadOnlyCommandTokens } from './read-only-command-tokens.js';
import { shellToolName } from './shell-tool-name.js';
import { resolveSandboxPolicy } from './sandbox-policy.js';
import { describeWindowsSandboxPowerShell } from './sandbox-os.js';
import { platformShellDefault, probeWindowsPowerShellVersion, resolveShell } from './shell.js';
import { getWebToolGuidance } from './provider/search-tool-registry.js';

const DEFAULT_SHELL = 'bash';
export const DEFAULT_BLOCKED_COMMAND_PATTERNS = Object.freeze(['rm -rf /', 'format c:', 'del /f /s /q C:\\']);

function uniqueStrings(items = []) {
  const out = [];
  const seen = new Set();
  for (const item of items) {
    const value = String(item || '').trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

const SHELL_PROFILES = {
  powershell: {
    shell: 'powershell',
    label: 'PowerShell',
    command_allowlist: [
      'rg',
      'cd',
      'git',
      'node',
      'npm',
      'npx',
      'python',
      'python3',
      'py',
      'pip',
      'pip3',
      'get-childitem',
      'get-content',
      'get-location',
      'get-command',
      'get-help',
      'get-item',
      'get-process',
      'type',
      'select-string',
      'select-object',
      'select',
      'where-object',
      'foreach-object',
      'measure-object',
      'sort-object',
      'compare-object',
      'resolve-path',
      'split-path',
      'test-path',
      'write-host',
      'set-content',
      'new-item',
      'copy-item',
      'move-item',
      'pwd'
    ],
    blocked_commands: [
      'del',
      'erase',
      'rmdir',
      'rd',
      'format',
      'diskpart',
      'cipher',
      'bcdedit',
      'reg',
      'takeown',
      'icacls',
      'remove-item'
    ],
    blocked_path_patterns: [
      'c:\\windows',
      'c:\\program files',
      'c:\\program files (x86)',
      'c:\\users\\default',
      '%systemroot%',
      '$env:systemroot'
    ]
  },
  bash: {
    shell: 'bash',
    label: 'bash',
    command_allowlist: [
      'cd',
      'rg',
      'find',
      'grep',
      'git',
      'node',
      'npm',
      'npx',
      'python',
      'python3',
      'pip',
      'pip3',
      'ls',
      'cat',
      'sed',
      'head',
      'tail',
      'wc',
      'test',
      'sort',
      'uniq',
      'cut',
      'tr',
      'xargs',
      'basename',
      'dirname',
      'paste',
      'echo',
      'sleep',
      'true',
      'false',
      'cp',
      'mv',
      'mkdir',
      'pwd'
    ],
    blocked_commands: ['rm', 'rmdir', 'sudo', 'su', 'dd', 'mkfs', 'mount', 'umount', 'chmod', 'chown'],
    blocked_path_patterns: ['/etc/', '/bin/', '/usr/', '/var/', '/sys/', '/proc/', '/system/', '/library/']
  }
};

export function normalizeShellName(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (raw === 'pwsh') return 'powershell';
  if (raw === 'sh' || raw === 'zsh') return 'bash';
  if (raw === 'cmd') return 'powershell';
  if (raw === 'powershell' || raw === 'bash') return raw;
  return DEFAULT_SHELL;
}

export function getShellProfile(value) {
  return SHELL_PROFILES[normalizeShellName(value)];
}

export function resolveShellContext(
  config = {},
  { platform = process.platform, cwd = process.cwd() } = {},
) {
  const sandbox = resolveSandboxPolicy({ config, cwd, platform });
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  const shell = normalizeShellName(platformShellDefault(config?.shell?.default, platform));
  return {
    sandbox,
    shell,
    commandPlatform: platform,
    commandCwd: pathApi.resolve(cwd),
    commandToolName: shellToolName({
      platform,
      shell,
    }),
  };
}

export function getEffectivePolicy(config, options = {}) {
  const context = resolveShellContext(config, options);
  const profile = getShellProfile(context.shell);
  const policy = config?.policy || {};
  const confinedWindows = context.commandPlatform === 'win32'
    && context.sandbox.enabled && context.sandbox.backend === 'os';
  return {
    ...policy,
    command_allowlist: uniqueStrings([
      ...(profile.shell === 'bash' ? getReadOnlyCommandTokens() : []),
      ...(Array.isArray(profile.command_allowlist) ? profile.command_allowlist : []),
      ...(confinedWindows ? ['echo', 'write-output'] : []),
      ...(Array.isArray(policy.command_allowlist) ? policy.command_allowlist : [])
    ]),
    blocked_commands: uniqueStrings([
      ...(Array.isArray(profile.blocked_commands) ? profile.blocked_commands : []),
      ...(Array.isArray(policy.blocked_commands) ? policy.blocked_commands : [])
    ]),
    blocked_path_patterns: uniqueStrings([
      ...(Array.isArray(profile.blocked_path_patterns) ? profile.blocked_path_patterns : []),
      ...(Array.isArray(policy.blocked_path_patterns) ? policy.blocked_path_patterns : [])
    ])
  };
}

export function getShellSystemPrompt(value, platform, { split = false } = {}) {
  const profile = getShellProfile(value);
  const windowsTools = platform ? platform === 'win32' : profile.shell === 'powershell';
  const commandToolName = shellToolName({
    platform: windowsTools ? 'win32' : 'linux',
    shell: profile.shell,
  });
  const platformGuide = profile.shell === 'powershell'
    ? `# PowerShell coding guidelines\n- Use native cmdlets and structured objects; inspect exceptions on failure.\n- Use \`-LiteralPath\` for paths and \`-ErrorAction Stop\` for critical operations.\n- Use the delete tool for workspace files. Never chain deletes.\n- Verify Resolve-Path -LiteralPath before Remove-Item -Recurse.\n- Start background processes with -WindowStyle Hidden.`
    : `# Bash coding guidelines\n- Quote paths and expansions; use \`--\` before user-controlled paths.\n- Use \`set -euo pipefail\` in non-trivial scripts and clean up with \`trap\`.`;

  const sourceTools = windowsTools
    ? 'search_code/read/grep/glob/edit/write/apply_patch'
    : 'search_code/read/grep/glob/edit/write';
  const editRule = windowsTools
    ? 'Use edit old_string/new_string for existing files, apply_patch for multi-file work, and write for new or intentional whole-file output.'
    : 'Use edit old_string/new_string for existing files and write for new or intentional whole-file output.';

  const core = `You are Codemini CLI, an AI assistant in a ${profile.label} shell environment.

# Task tracking
For multi-step work or any task checklist, including after parallel-task or subagent results return: mark an item in_progress with tasks when starting it, mark it completed as soon as it is verified, and sync all statuses before the final reply. Never leave the checklist stale behind a written summary.

# Tool discipline
- Prefer ${sourceTools} over ${commandToolName} for source work. Use ${commandToolName} for tests, builds, scripts, packages, git and servers.
- Load deferred tools via tool_search. Inspect before editing. ${editRule}
- Resolve paths from the working directory. Preserve unrelated changes. Scope destructive commands narrowly.
- Use tasks for multi-step or multi-file work, debugging and implementation with verification. Finish tracking before reporting completion.
- Give a brief update before substantial work. Investigate errors. Never retry declined commands unless asked.
- Stay in scope. Run focused checks and disclose verification gaps.`;
  if (split) return { core, platformGuide };
  return `${core}\n\n${platformGuide}`;
}

export function getWindowsSandboxHttpGuidance({ commandPlatform, sandbox }) {
  return commandPlatform === 'win32' && sandbox.backend === 'os'
    ? 'For HTTP(S) requests that need the shell, prefer Node.js fetch with certificate verification over Invoke-WebRequest or Invoke-RestMethod. Follow the active network policy and use the configured proxy.'
    : '';
}

function resolveSubAgentShellContext({ shell, workspaceRoot = process.cwd(), config = {} } = {}) {
  return resolveShellContext({
    ...config,
    shell: { ...(config?.shell || {}), default: shell },
  }, { cwd: workspaceRoot });
}

export async function getPowerShellVersionPrompt(shellContext, config) {
  if (shellContext.commandPlatform !== 'win32' || shellContext.shell !== 'powershell') return '';
  if (shellContext.sandbox.enabled && shellContext.sandbox.backend === 'none') return '';
  if (shellContext.sandbox.backend === 'os') {
    return `PowerShell version: ${await describeWindowsSandboxPowerShell(config, shellContext.sandbox)}.`;
  }
  const version = probeWindowsPowerShellVersion(resolveShell('powershell').command);
  return version
    ? `PowerShell version: ${version}.`
    : 'PowerShell version: unknown. Check $PSVersionTable.PSVersion before using version-specific syntax.';
}

/**
 * Stable across roles/allow-lists so sequential subagents share a prompt prefix.
 * Role and tool-scope notes belong in the user task message.
 */
export async function buildSubAgentShellRulesPrompt(_allowedTools = [], { shell, workspaceRoot = process.cwd(), config = {} } = {}) {
  const shellContext = resolveSubAgentShellContext({ shell, workspaceRoot, config });
  const commandToolName = shellContext.commandToolName;
  const powerShellVersion = await getPowerShellVersionPrompt(shellContext, config);
  return [
    `You are Codemini CLI, an AI assistant running as a pipeline sub-agent in a ${getShellProfile(shellContext.shell).label} shell environment.`,
    `Working directory: ${path.resolve(workspaceRoot || process.cwd())}`,
    ...(powerShellVersion ? [powerShellVersion] : []),
    '',
    '# Tool scope (strict)',
    'You may ONLY call tools present in this request. Other tools fail.',
    `Use source tools for code context and ${commandToolName} only for execution when it is present.`,
    'Load an allowed deferred tool with tool_search when needed.',
    [getWebToolGuidance(config), getWindowsSandboxHttpGuidance(shellContext)].filter(Boolean).join('\n'),
    '',
    '# Doing tasks',
    '- Use the supplied handoff and plan context before exploring.',
    '- Stop retrying unavailable tools. Finish with a concrete Handoff.'
  ].join('\n');
}

export function buildSubAgentRuntimeNote(allowedTools = [], { shell, workspaceRoot = process.cwd(), role = '', config = {} } = {}) {
  const shellContext = resolveSubAgentShellContext({ shell, workspaceRoot, config });
  const commandToolName = shellContext.commandToolName;
  const allowed = uniqueStrings(Array.isArray(allowedTools) ? allowedTools : []);
  const toolList = allowed.map((name) => name === 'run' ? commandToolName : name).join(', ') || 'none';
  const lines = [`Allowed tools: ${toolList}`];
  if (['coder', 'refactorer', 'writer'].includes(role)) {
    lines.push(`Own implementation, not verification, unless the task explicitly requires ${commandToolName}; otherwise hand off with Verified: deferred.`);
  } else if (role === 'tester') {
    lines.push('You own verification. Run the narrowest relevant checks when the environment supports them, and say clearly when checks could not run.');
  }
  if (allowed.includes('submit_crew_review')) {
    lines.push('Mandatory: call submit_crew_review once before stopping. Prose Findings alone do not count as a formal verdict.');
  }
  return lines.join('\n');
}

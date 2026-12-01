import fs from 'node:fs';
import path from 'node:path';
import { getPowerShellVersionPrompt, getShellSystemPrompt, getWindowsSandboxHttpGuidance, resolveShellContext } from './shell-profile.js';
import { describeOsSandbox, requiresSandboxNetworkGrant } from './sandbox-policy.js';
import { getSearchFewShotBlock, getWebToolGuidance } from './provider/search-tool-registry.js';

// Layout (stable first, volatile last, see PROMPT-ASSEMBLY):
//   core (identity, tool discipline, writing, web) -> platform (shell guide,
//   tool-call conventions) -> sandbox rule -> <environment> -> extra blocks.
// Nothing here depends on the execution mode, so switching modes keeps this
// whole prefix byte-identical. Mode-specific text lives in the mode block.

function resolvePromptCwd(options = {}) {
  const raw = options.workspaceRoot || options.cwd || process.cwd();
  try {
    return path.resolve(raw);
  } catch {
    return String(raw || process.cwd());
  }
}

function getToolCallConventionsBlock(config = {}, cwd = process.cwd(), platform = process.platform) {
  const shellContext = resolveShellContext(config, { cwd, platform });
  const isWin = shellContext.commandPlatform === 'win32';
  const toolPath = (...segments) => JSON.stringify((platform === 'win32' ? path.win32 : path.posix).join(cwd, ...segments));
  const authServicePath = toolPath('src', 'auth', 'service.ts');
  const lines = [
    '# Tool calls',
    'Tool arguments must be valid JSON; escape newlines inside string values. Prefer absolute paths.',
    'Tool: search_code({"query":"auth flow","path":"src","max_results":3})',
    `Tool: read({"file_path":${authServicePath}})`,
    `Tool: edit({"file_path":${authServicePath},"old_string":"loginUser","new_string":"signInUser"})`,
    `Tool: write({"file_path":${toolPath('notes.txt')},"content":"todo\\n"})`,
    'Use skill({"query":"workflow"}) for skill discovery instead of scanning skill directories.',
    'tasks replaces the whole checklist on each call:',
    'Tool: tasks({"tasks":[{"content":"Inspect relevant code","status":"in_progress"},{"content":"Run focused verification","status":"pending"}]})',
  ];
  if (isWin) {
    lines.push('Tool: apply_patch({"patch_text":"*** Begin Patch\\n*** Add File: notes.txt\\n+todo\\n*** End Patch"})');
  }
  return lines.join('\n');
}

export function getSandboxRuleBlock(config = {}, cwd = process.cwd(), platform = process.platform) {
  const shellContext = resolveShellContext(config, { cwd, platform });
  const osConfine = shellContext.sandbox.backend === 'os';
  const isWin = shellContext.commandPlatform === 'win32';
  const unavailable = shellContext.sandbox.enabled && shellContext.sandbox.backend === 'none';
  const canAskApproval = config.execution?.approval_mode !== 'full_access';
  const escalationHint = canAskApproval
    ? ' Request wider sandbox permissions with a justification only when the task explicitly requires them.'
    : '';
  if (unavailable) {
    // Must match the shell tool: tools.js advertises it with sandbox_permissions
    // only when approval is possible, and drops it otherwise.
    return canAskApproval
      ? 'The shell sandbox is unavailable. Shell commands run only on the host after the user approves: set sandbox_permissions to danger-full-access with a justification. Prefer file tools when they suffice.'
      : 'The shell sandbox is unavailable, so there is no shell tool. Use the file tools.';
  }
  const accessRule = shellContext.sandbox.mode === 'read-only'
    ? `The sandbox is read-only: inspect and verify only.${escalationHint}`
    : shellContext.sandbox.mode === 'workspace-write'
      ? `Writes are confined to the project workspace and temporary directory.${escalationHint}`
      : 'No filesystem sandbox is active. Keep writes and destructive commands narrowly scoped to the user request.';
  if (!osConfine) return `Shell commands run directly on the host. ${accessRule}`;
  return [
    `Shell commands run under OS confinement (${describeOsSandbox(platform)}, ${shellContext.sandbox.mode}). Use workspace-relative or absolute host paths.`,
    isWin ? 'PowerShell reports the host path via (Get-Location).ProviderPath.' : '',
    accessRule,
    getWindowsSandboxHttpGuidance(shellContext),
  ].filter(Boolean).join(' ');
}

function findGitRoot(cwd) {
  let current = cwd;
  while (true) {
    try {
      fs.accessSync(path.join(current, '.git'));
      return current;
    } catch {}
    const parent = path.dirname(current);
    if (parent === current) return '';
    current = parent;
  }
}

function getEnvBlock(cwd = process.cwd(), config = {}, platform = process.platform) {
  const isGitRepo = Boolean(findGitRoot(cwd));
  const context = resolveShellContext(config, { cwd, platform });
  const powerShellVersion = getPowerShellVersionPrompt(context, config);
  const osConfine = context.sandbox.backend === 'os';
  const sandboxLabel = osConfine
    ? `${context.sandbox.mode} (${describeOsSandbox(platform)})`
    : context.sandbox.enabled && context.sandbox.backend === 'none'
      ? `${context.sandbox.mode} (unavailable)`
      : context.sandbox.mode;

  const network = osConfine
    ? (requiresSandboxNetworkGrant(context.sandbox, config) ? 'shell commands denied by default; web tools unaffected' : 'outbound allowed by the sandbox policy')
    : context.sandbox.enabled ? 'sandbox unavailable' : 'host networking';

  return `<environment>
Working directory: ${cwd}
Is directory a git repo: ${isGitRepo ? 'Yes' : 'No'}
Platform: ${context.commandPlatform}
Shell: ${context.shell || 'unknown'}${powerShellVersion ? `\n${powerShellVersion}` : ''}
Network: ${network}
Sandbox: ${sandboxLabel}
</environment>`;
}

export function getMarkdownImageBlock() {
  return 'This UI renders Markdown images. When you have a public image URL, embed it with `![description](url)`. Never claim you cannot display images. If no direct URL exists, share the page link instead.';
}

function getNaturalWritingBlock() {
  return `# Natural writing
Lead with the result; avoid filler. Preserve facts, uncertainty, citations, code, numbers, and constraints; never invent details. Follow the user's requested format and terminology.`;
}

/** Daily-mode additions (normal mode block): search example, tone defaults, Markdown images. */
export function getDailyModePromptAdditions(config = {}) {
  return [
    getSearchFewShotBlock(config),
    'Technical, legal, research, and reference writing should remain precise and neutral. Explicit user instructions about tone, formatting, terminology, emoji, or voice override these defaults.',
    getMarkdownImageBlock(),
  ].filter(Boolean).join('\n');
}

function normalizePromptBlocks(blocks) {
  if (!blocks) return [];
  if (Array.isArray(blocks)) return blocks.filter(Boolean).map(String);
  return [String(blocks)].filter(Boolean);
}

export function buildDefaultSystemPrompt(config = {}, options = {}) {
  const cwd = resolvePromptCwd(options);
  const platform = options.platform || process.platform;
  const shellContext = resolveShellContext(config, { cwd, platform });
  const { core, platformGuide } = getShellSystemPrompt(shellContext.shell, shellContext.commandPlatform, { split: true });
  return [
    core,
    getNaturalWritingBlock(),
    getWebToolGuidance(config),
    platformGuide,
    getToolCallConventionsBlock(config, cwd, platform),
    getSandboxRuleBlock(config, cwd, platform),
    getEnvBlock(cwd, config, platform),
    ...normalizePromptBlocks(options.extraPrompts)
  ].filter(Boolean).join('\n\n');
}

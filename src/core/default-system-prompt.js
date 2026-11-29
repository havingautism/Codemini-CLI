import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { getShellSystemPrompt, resolveShellContext } from './shell-profile.js';
import { describeOsSandbox, requiresSandboxNetworkGrant } from './sandbox-policy.js';
import { getSearchFewShotBlock, getWebToolGuidance } from './provider/search-tool-registry.js';

function resolvePromptCwd(options = {}) {
  const raw = options.workspaceRoot || options.cwd || process.cwd();
  try {
    return path.resolve(raw);
  } catch {
    return String(raw || process.cwd());
  }
}

function getToolFewShotBlock(config = {}, cwd = process.cwd(), platform = process.platform) {
  const shellContext = resolveShellContext(config, { cwd, platform });
  const osConfine = shellContext.sandbox.backend === 'os';
  const toolPath = (...segments) => JSON.stringify((platform === 'win32' ? path.win32 : path.posix).join(cwd, ...segments));
  const authServicePath = toolPath('src', 'auth', 'service.ts');
  const notesPath = toolPath('notes.txt');
  const isWin = shellContext.commandPlatform === 'win32';
  const filePathArg = platform === 'win32' ? 'path' : 'file_path';
  const editExample = `Tool: edit({"${filePathArg}":${authServicePath},"old_string":"loginUser","new_string":"signInUser"})`;
  const readExample = `Tool: read({"${filePathArg}":${authServicePath}})`;
  const newFileExample = `Tool: write({"${filePathArg}":${notesPath},"content":"todo\\n"})`;
  const discoveryHint = isWin
    ? `Tool: tool_search({"query":"glob"})
Tool: glob({"pattern":"src/**/*.ts"})`
    : `Use glob and grep directly when available. Example:
Tool: glob({"pattern":"src/**/*.ts"})
Tool: grep({"pattern":"loginUser","path":"src"})`;
  const patchToolHint = isWin
    ? `For a large or multi-file code patch, use apply_patch with one escaped patch_text string:
Tool: apply_patch({"patch_text":"*** Begin Patch\\n*** Update File: ${path.join('src', 'auth', 'service.ts').replace(/\\/g, '/')}\\n@@\\n-export const enabled = false;\\n+export const enabled = true;\\n*** End Patch"})`
    : '';
  const unavailable = shellContext.sandbox.enabled && shellContext.sandbox.backend === 'none';
  const canAskApproval = config.execution?.approval_mode !== 'full_access';
  const escalationHint = canAskApproval
    ? ' Request wider sandbox permissions with a justification only when the task explicitly requires them.'
    : '';
  const accessRule = unavailable
    ? 'The requested shell sandbox is unavailable. Shell commands are blocked in this mode. Continue with available file tools or ask the user to choose full system access for host shell commands.'
    : shellContext.sandbox.mode === 'read-only'
    ? `The sandbox is read-only: inspect and verify only.${escalationHint}`
    : shellContext.sandbox.mode === 'workspace-write'
      ? `Writes are confined to the project workspace and temporary directory.${escalationHint}`
      : 'No filesystem sandbox is active. Keep writes and destructive commands narrowly scoped to the user request.';
  const sandboxHint = osConfine
    ? `Shell commands run under OS confinement (${describeOsSandbox(platform)}, ${shellContext.sandbox.mode}). Use workspace-relative or absolute host paths.${isWin ? ' PowerShell reports the host path via (Get-Location).ProviderPath.' : ''} ${accessRule}`
    : unavailable ? accessRule : `Shell commands run directly on the host. ${accessRule}`;
  const patchHint = [patchToolHint, sandboxHint].filter(Boolean).join('\n');

  return `# Tool call examples
Prefer absolute paths when available.
Tool arguments must be valid JSON; escape newlines inside string values.

Tool: search_code({"query":"auth flow","path":"src","max_results":3})
${readExample}
${editExample}
${newFileExample}

${discoveryHint}
Use skill({"query":"workflow"}) for skill discovery instead of scanning skill directories.
tasks replaces the whole checklist on each call:
Tool: tasks({"tasks":[{"content":"Inspect relevant code","status":"in_progress"},{"content":"Run focused verification","status":"pending"}]})
${patchHint}`;
}

function getEnvBlock(cwd = process.cwd(), config = {}, platform = process.platform) {
  let isGitRepo = false;
  try {
    fs.accessSync(path.join(cwd, '.git'));
    isGitRepo = true;
  } catch {}

  const context = resolveShellContext(config, { cwd, platform });
  const osConfine = context.sandbox.backend === 'os';
  const commandPlatform = context.commandPlatform;
  const sandboxLabel = osConfine
    ? `${context.sandbox.mode} (${describeOsSandbox(platform)})`
    : context.sandbox.enabled && context.sandbox.backend === 'none'
      ? `${context.sandbox.mode} (unavailable)`
      : context.sandbox.mode;

  const network = osConfine
    ? (requiresSandboxNetworkGrant(context.sandbox, config) ? 'denied by default' : 'outbound allowed by the sandbox policy')
    : context.sandbox.enabled ? 'sandbox unavailable' : 'host networking';

  return `<environment>
Working directory: ${cwd}
Is directory a git repo: ${isGitRepo ? 'Yes' : 'No'}
Host platform: ${platform}
Command platform: ${commandPlatform}
Shell: ${context.shell || os.userInfo().shell || 'unknown'}
Shell working directory: ${context.commandCwd}
OS Version: ${os.version || os.release()}
Network: ${network}
Sandbox: ${sandboxLabel}
</environment>`;
}

function getMarkdownImageBlock() {
  return 'This UI renders Markdown images. When you have a public image URL, embed it with `![description](url)`. Never claim you cannot display images. If no direct URL exists, share the page link instead.';
}

function getNaturalWritingBlock(coding) {
  if (coding) {
    return `# Natural writing
Lead with the result in the user's language. Preserve facts, uncertainty, citations, code, and constraints. Follow the user's requested format and terminology.`;
  }
  return `# Natural writing
Write plainly in the user's language. Lead with the result; avoid filler and unnecessary structure.
Preserve facts, uncertainty, citations, code, numbers, and constraints. Never invent details.
Technical, legal, research, and reference writing should remain precise and neutral.
Explicit user instructions about tone, formatting, terminology, emoji, or voice override these defaults.`;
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
  const executionMode = String(options.executionMode ?? config.execution?.mode ?? '').trim().toLowerCase();
  const coding = ['plan', 'code', 'coding', 'spec', 'crew'].includes(executionMode);
  return [
    getShellSystemPrompt(shellContext.shell, shellContext.commandPlatform),
    getToolFewShotBlock(config, cwd, platform),
    getWebToolGuidance(config),
    coding ? '' : getSearchFewShotBlock(config),
    getNaturalWritingBlock(coding),
    getMarkdownImageBlock(),
    getEnvBlock(cwd, config, platform),
    ...normalizePromptBlocks(options.extraPrompts)
  ].filter(Boolean).join('\n\n');
}

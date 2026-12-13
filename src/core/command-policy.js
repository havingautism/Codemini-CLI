import { isDangerousCommand } from './shell.js';
import path from 'node:path';
import { DEFAULT_BLOCKED_COMMAND_PATTERNS, getEffectivePolicy, getShellProfile, resolveShellContext } from './shell-profile.js';
import { getBaseConfigDir, getSkillsDir } from './paths.js';
import { inspectShellCommandPaths } from './shell-path-policy.js';
import { globalAppWritableRoots, isOsSandbox } from './sandbox-policy.js';

const SHELL_KEYWORDS = new Set([
  'if',
  'then',
  'elif',
  'else',
  'fi',
  'for',
  'while',
  'until',
  'do',
  'done',
  'case',
  'esac',
  'in',
  'function',
  'time',
  '{',
  '}'
]);

function firstToken(command) {
  const m = String(command || '').trim().match(/^"([^"]+)"|^'([^']+)'|^(\S+)/);
  const raw = (m && (m[1] || m[2] || m[3])) || '';
  const base = path.basename(raw).toLowerCase();
  return base.replace(/\.exe$/i, '');
}

function splitCommandSegments(command) {
  const text = String(command || '').trim();
  if (!text) return [];
  const segments = [];
  let current = '';
  let quote = '';
  let escapeNext = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];

    if (escapeNext) {
      current += ch;
      escapeNext = false;
      continue;
    }

    if (ch === '\\' && quote !== '\'') {
      current += ch;
      escapeNext = true;
      continue;
    }

    if (quote) {
      current += ch;
      if (ch === quote) quote = '';
      continue;
    }

    if (ch === '"' || ch === '\'') {
      quote = ch;
      current += ch;
      continue;
    }

    if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) {
      if (current.trim()) segments.push(current.trim());
      current = '';
      i += 1;
      continue;
    }

    if (ch === '&' && text[i - 1] === '>') {
      current += ch;
      continue;
    }

    if (ch === '|' || ch === ';' || ch === '&' || ch === '\n' || ch === '\r') {
      if (current.trim()) segments.push(current.trim());
      current = '';
      continue;
    }

    current += ch;
  }

  if (current.trim()) segments.push(current.trim());
  return segments;
}

function tokenizeTopLevel(command) {
  const text = String(command || '').trim();
  if (!text) return [];
  const tokens = [];
  let current = '';
  let quote = '';
  let escapeNext = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (escapeNext) {
      current += ch;
      escapeNext = false;
      continue;
    }
    if (ch === '\\' && quote !== '\'') {
      escapeNext = true;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = '';
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === '\'') {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }

  if (current) tokens.push(current);
  return tokens;
}

function unwrapShellPayload(command) {
  const tokens = tokenizeTopLevel(command);
  const token = firstToken(command);
  if (!['bash', 'sh', 'zsh', 'dash', 'ksh', 'powershell', 'pwsh', 'cmd'].includes(token)) return '';

  const index = tokens.findIndex((item, itemIndex) => {
    if (itemIndex === 0) return false;
    if (token === 'cmd') return /^\/[ck]$/i.test(item);
    if (token === 'powershell' || token === 'pwsh') return /^-(?:c|command)$/i.test(item);
    return /^-[a-z]*c[a-z]*$/i.test(item);
  });
  if (index < 0 || index + 1 >= tokens.length) return '';
  return tokens.slice(index + 1).join(' ').trim();
}

function collectCommandTokens(command) {
  const cmd = String(command || '').trim();
  if (!cmd) return [];

  const chained = splitCommandSegments(cmd);
  if (chained.length > 1) {
    return chained.flatMap((segment) => collectCommandTokens(segment));
  }

  const token = firstToken(cmd);
  const out = token ? [{ token, raw: cmd }] : [];
  const wrapped = unwrapShellPayload(cmd);
  if (wrapped && wrapped !== cmd) {
    out.push(...collectCommandTokens(wrapped));
  }
  for (const body of commandSubstitutionBodies(cmd)) {
    out.push(...collectCommandTokens(body));
  }
  return out;
}

// Inspect literal nested commands too: making syntax model-reviewable must not
// hide an explicit operation such as echo $(git push) from deterministic gates.
function commandSubstitutionBodies(text) {
  function backtickEnd(start) {
    for (let i = start + 1; i < text.length; i++) {
      if (text[i] === '\\') { i++; continue; }
      if (text[i] === '`') return i;
    }
    return text.length;
  }
  function parenthesisEnd(start) {
    let depth = 1;
    let quote = '';
    for (let i = start + 1; i < text.length; i++) {
      const ch = text[i];
      if (quote === "'") { if (ch === "'") quote = ''; continue; }
      if (ch === '\\') { i++; continue; }
      if (ch === '`') { i = backtickEnd(i); continue; }
      if ((ch === '$' || !quote && /[<>]/.test(ch)) && text[i + 1] === '(') { i = parenthesisEnd(i + 1); continue; }
      if (quote === '"') { if (ch === '"') quote = ''; continue; }
      if (ch === "'" || ch === '"') { quote = ch; continue; }
      if (ch === '(') depth++;
      if (ch === ')' && --depth === 0) return i;
    }
    return text.length;
  }
  const bodies = [];
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote === "'") { if (ch === "'") quote = ''; continue; }
    if (ch === '\\') { i++; continue; }
    if (ch === '`') {
      const end = backtickEnd(i);
      bodies.push(text.slice(i + 1, end));
      i = end;
      continue;
    }
    if ((ch === '$' || !quote && /[<>]/.test(ch)) && text[i + 1] === '(') {
      const end = parenthesisEnd(i + 1);
      bodies.push(text.slice(i + 2, end));
      i = end;
      continue;
    }
    if (ch === '"') quote = quote === '"' ? '' : '"';
    if (ch === "'" && !quote) quote = "'";
  }
  return bodies;
}

function includesAny(haystackLower, patterns = []) {
  return patterns.some((p) => haystackLower.includes(String(p).toLowerCase()));
}

// Restrict the shortcut to literal environment diagnostics. Parentheses, member
// access and pipelines in other PowerShell expressions still need review.
const POWERSHELL_PROBE_STATEMENTS = [
  /^\$psversiontable\.psversion(?:\.tostring\(\))?$/i,
  /^\[system\.environment\]::osversion\.versionstring$/i,
  /^\(get-location\)\.providerpath$/i,
  /^\$env:username$/i,
  /^\(get-command[ \t]+pwsh,[ \t]*python,[ \t]*node[ \t]+-erroraction[ \t]+silentlycontinue[ \t]*\|[ \t]*select-object[ \t]+name,[ \t]*version[ \t]*\|[ \t]*format-table[ \t]+-autosize[ \t]*\|[ \t]*out-string\)$/i,
];

function isPowerShellEnvironmentProbe(command) {
  return command.split(/[;\r\n]/).every((statement) =>
    POWERSHELL_PROBE_STATEMENTS.some((pattern) => pattern.test(statement.trim())));
}

/** bash 下会被阻止的删除类命令 token */
const BASH_DELETE_TOKENS = new Set(['rm', 'rmdir']);
/** PowerShell 下会被阻止的删除类命令 token */
const POWERSHELL_DELETE_TOKENS = new Set(['del', 'erase', 'rmdir', 'rd', 'remove-item', 'ri']);

function suggestionForToken(token, config) {
  const shell = String(config?.shell?.default || '').toLowerCase();

  /* 删除类命令：优先引导 LLM 使用 delete 工具 */
  if (
    (shell !== 'powershell' && BASH_DELETE_TOKENS.has(token)) ||
    (shell === 'powershell' && POWERSHELL_DELETE_TOKENS.has(token))
  ) {
    return 'Use the delete tool to remove files or directories inside the workspace. Do not use shell commands for deletion.';
  }

  if (token === 'find' || token === 'grep') {
    return shell === 'powershell'
      ? 'Prefer structured tools like grep, list, read, and edit first. If you need shell fallback, use allowed search and context commands such as Get-ChildItem, Select-String, Get-Content, or rg when available.'
      : 'Prefer structured tools like grep, glob, list, read, and edit first. If you need shell fallback, use allowed search and context commands such as rg, find, grep, sed, cat, or ls.';
  }
  if (shell === 'powershell') {
    return 'Prefer structured tools like read, edit, create, grep, and list first. If you need shell fallback, use allowed shell commands for search and local context such as Get-ChildItem, Get-Content, Select-String, or rg when available.';
  }
  return 'Prefer structured tools like read, edit, create, grep, glob, and list first. If you need shell fallback, use allowed shell commands for search and local context such as rg, find, grep, sed, cat, or ls.';
}

function allowedPathRoots(workspaceRoot, config = {}) {
  return [
    workspaceRoot,
    path.join(getBaseConfigDir(), 'workspace'),
    getSkillsDir(),
    // Global app dirs stay reachable from shell commands: session artifacts,
    // uploaded attachments and the memory engine. Platform paths come from
    // getBaseConfigDir().
    ...globalAppWritableRoots(),
    ...(Array.isArray(config?.policy?.allowed_paths) ? config.policy.allowed_paths : [])
  ]
    .map((item) => String(item || '').trim())
    .filter(Boolean);
}

function validateCdSegment(command) {
  const tokens = tokenizeTopLevel(command);
  if (tokens.length === 1) {
    return { allowed: false, reason: 'cd requires a target path in safe mode' };
  }
  if (tokens.length !== 2) {
    return { allowed: false, reason: 'cd only supports a single target path in safe mode' };
  }

  const rawTarget = String(tokens[1] || '').trim();
  if (!rawTarget || rawTarget.startsWith('-')) {
    return { allowed: false, reason: 'cd target is not allowed in safe mode' };
  }

  return { allowed: true };
}

export function allowAllCommandsInNoReview(config, approvalMode) {
  return approvalMode === 'full_access' && config?.policy?.no_review_allow_all_commands === true;
}

export function evaluateCommandPolicy(command, config, workspaceRoot = process.cwd(), platform = process.platform, approvalMode) {
  const shellContext = resolveShellContext(config, { cwd: workspaceRoot, platform });
  const policy = getEffectivePolicy(config, { cwd: workspaceRoot, platform });
  const cmd = String(command || '').trim();
  const lower = cmd.toLowerCase();
  if (!cmd) {
    return { allowed: false, reason: 'empty command' };
  }

  const allowAll = allowAllCommandsInNoReview(config, approvalMode);
  // Older config files persist the built-in pattern list alongside user additions.
  const patterns = Array.isArray(policy.blocked_command_patterns) ? policy.blocked_command_patterns : [];
  const hasDefaultPrefix = allowAll && DEFAULT_BLOCKED_COMMAND_PATTERNS.every((pattern, i) => patterns[i] === pattern);
  const blockedPatterns = hasDefaultPrefix ? patterns.slice(DEFAULT_BLOCKED_COMMAND_PATTERNS.length) : patterns;
  if ((allowAll || !policy.allow_dangerous_commands) && isDangerousCommand(cmd, blockedPatterns, { checkBuiltins: !allowAll })) {
    return { allowed: false, hardDeny: true, reason: 'blocked by dangerous command pattern' };
  }

  const ambiguousSyntax = /[`]|\$\(|[<>]\(/.test(cmd);

  const allowedRoots = allowedPathRoots(workspaceRoot, config);
  const pathInspection = inspectShellCommandPaths({
    command: cmd,
    shell: shellContext.shell,
    workspaceRoot: shellContext.commandCwd,
    allowedRoots,
  });
  const blockedPaths = Array.isArray(config?.policy?.blocked_path_patterns) ? config.policy.blocked_path_patterns : [];
  if (includesAny(lower, blockedPaths) || pathInspection.candidates.some(({ resolved }) =>
    resolved && includesAny(resolved.toLowerCase(), blockedPaths))) {
    return { allowed: false, hardDeny: true, reason: 'blocked path by policy' };
  }
  if (!allowAll && includesAny(lower, policy.blocked_path_patterns)) {
    const pathLike = pathInspection.candidates.filter(
      (candidate) => candidate.kind === 'absolute' || candidate.kind === 'relative-escape',
    );
    const onlyAllowedRoots = pathLike.length > 0 && pathLike.every((candidate) => candidate.outside !== true);
    if (!onlyAllowedRoots) {
      return { allowed: false, hardDeny: true, reason: 'blocked protected system path' };
    }
  }

  const token = firstToken(cmd);
  const inspectedTokens = collectCommandTokens(cmd);
  const allowlist = Array.isArray(policy.command_allowlist) ? policy.command_allowlist : [];
  const blockedExecutables = allowAll ? [] : getShellProfile(shellContext.shell).blocked_commands;
  const configuredBlockedCommands = Array.isArray(config?.policy?.blocked_commands)
    ? config.policy.blocked_commands.map((value) => String(value || '').trim()).filter(Boolean)
    : [];
  let cdFailure;
  for (const item of inspectedTokens) {
    if (SHELL_KEYWORDS.has(item.token)) continue;
    if (policy.safe_mode && item.token === 'cd') {
      const cdCheck = validateCdSegment(item.raw);
      if (!cdCheck.allowed) {
        cdFailure = { allowed: false, reason: cdCheck.reason, suggestion: suggestionForToken(item.token, config) };
      }
    }
    const executable = item.token.replace(/^\(+|\)+$/g, '').replace(/\.(?:com|exe)$/, '');
    const blocked = blockedExecutables.includes(executable)
      || (platform !== 'win32' && executable.startsWith('mkfs.') && blockedExecutables.includes('mkfs'))
      || configuredBlockedCommands.some((name) => name.toLowerCase().replace(/\.(?:com|exe)$/, '') === executable);
    if (blocked) {
      return { allowed: false, hardDeny: true, reason: `blocked command: ${item.token}`, suggestion: suggestionForToken(item.token, config) };
    }
  }

  const outside = pathInspection.outside[0];
  if (outside && shellContext.sandbox.enabled) {
    const reason = outside.kind === 'relative-escape'
      ? `relative path escapes workspace or allowed paths: ${outside.value}`
      : `absolute path outside workspace or allowed paths: ${outside.value}`;
    return {
      allowed: false, outsideSandbox: true, reason,
      outsidePaths: [...new Set(pathInspection.outside.map(item => item.resolved || item.value))],
      suggestion: 'Request sandbox_permissions with a justification if the operation needs access outside the sandbox.',
    };
  }

  if (allowAll || !policy.safe_mode) return { allowed: true };
  if (cdFailure) return cdFailure;

  // Explicit command/path restrictions take precedence over model-reviewable
  // syntax and allowlist misses, so a low-risk verdict cannot hide a hard gate.
  if (ambiguousSyntax) return { allowed: false, reason: 'ambiguous command substitution requires approval' };
  if (platform === 'win32' && isPowerShellEnvironmentProbe(cmd)
    && isOsSandbox(shellContext.sandbox)) {
    return { allowed: true, readOnlyPowerShellProbe: true };
  }
  for (const item of inspectedTokens) {
    if (SHELL_KEYWORDS.has(item.token)) continue;
    if (allowlist.length > 0 && !allowlist.includes(item.token)) {
      return { allowed: false, reason: `command not in allowlist: ${item.token}`, suggestion: suggestionForToken(item.token, config) };
    }
  }

  return { allowed: true };
}

export { collectCommandTokens, firstToken };

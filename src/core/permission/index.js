/**
 * Codemini permission engine, modelled on OpenCode v2.4.3.
 *
 * User-facing config keeps the v1 `permission` object (bash/edit/webfetch/...)
 * and also accepts a v2 `permissions` array. Evaluation is last-match-wins.
 */

import path from 'node:path';
import { defaultRules, DEFAULT_EXTERNAL_ASK, DEPRECATED_SETTINGS, DESTRUCTIVE_SHELL_DENIES, READONLY_SHELL_ALLOWS, ROUTINE_SHELL_ALLOWS } from './defaults.js';
import { evaluate, evaluateAll, evaluateMatchingRules, fromConfig, mergeRules, normalizeAction, normalizeEffect } from './evaluate.js';
import { isPowerShellName, parseShellCommand, redirectSafeMatch } from './shell-parse.js';
import { inspectShellCommandPaths } from '../shell-path-policy.js';
import { isSessionReadFile } from '../sandbox-policy.js';
import { parsePatchText } from '../patch-parser.js';
import { isUniversalPattern, match as wildcardMatch } from './wildcard.js';

export { defaultRules, DEPRECATED_SETTINGS, DESTRUCTIVE_SHELL_DENIES, READONLY_SHELL_ALLOWS, ROUTINE_SHELL_ALLOWS };
export { evaluate, evaluateAll, fromConfig, mergeRules, normalizeAction, normalizeEffect };
export { isPowerShellName, parseShellCommand, redirectSafeMatch };
export { isUniversalPattern, wildcardMatch };
export { prefix, savePattern, ARITY } from './arity.js';

const EDIT_TOOLS = new Set(['edit', 'write', 'create', 'apply_patch', 'multiedit', 'patch']);
const READ_TOOLS = new Set([
  'read', 'search_code', 'grep', 'glob', 'list', 'ast_grep', 'ast_query', 'read_ast_node',
  'query_project_index', 'query_project_graph',
]);
const DIRECTORY_ONLY_SKIP = true;

function isWithinWorkspace(workspaceRoot, candidate) {
  if (!candidate) return true;
  const root = path.resolve(workspaceRoot || process.cwd());
  const absolute = path.resolve(root, String(candidate));
  const relative = path.relative(root, absolute);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

export function resolveApprovalMode(config = {}) {
  const raw = String(config?.execution?.approval_mode || '').toLowerCase().replace(/-/g, '_');
  return ['review', 'auto', 'full_access'].includes(raw) ? raw : 'review';
}

export function isPlanReadOnlyMode(config = {}, executionMode = '') {
  const mode = String(executionMode || config?.execution?.mode || '').toLowerCase();
  // `plan` remains Codemini's coding/build mode. A dedicated read-only planning
  // mode is `planning` / `explore-plan`.
  return mode === 'planning' || mode === 'explore-plan';
}

function hasExplicitPermissionConfig(config = {}) {
  return config?.permission != null || (Array.isArray(config?.permissions) && config.permissions.length > 0);
}

/**
 * Build the effective ruleset: defaults (or empty if the user wrote rules) +
 * user rules + session "always allow" memories + compatibility overlays.
 */
const MUTATING_ALWAYS_ALLOW_SKIP = new Set(['shell', 'edit', 'delete']);

export function buildRuleset(config = {}, { sessionAllows = [], executionMode = '', alwaysAllowTools = [], allowAllCommands = false } = {}) {
  const planReadOnly = isPlanReadOnlyMode(config, executionMode);
  const userRules = mergeRules(fromConfig(config?.permission), fromConfig(config?.permissions));
  const baseline = hasExplicitPermissionConfig(config)
    ? [
        { action: 'doom_loop', resource: '*', effect: 'ask' },
        DEFAULT_EXTERNAL_ASK,
      ]
    : defaultRules({ planReadOnly, allowAllCommands });
  // The policy list is additive. Editing it must never replace the baseline or other permission rules.
  const shellDenies = Array.isArray(config?.policy?.shell_denies)
    ? config.policy.shell_denies.map((resource) => ({ action: 'shell', resource, effect: 'deny' }))
    : [];

  const compat = [];
  const alwaysTools = [
    ...(Array.isArray(config?.execution?.always_allow_tools) ? config.execution.always_allow_tools : []),
    ...(Array.isArray(alwaysAllowTools) ? alwaysAllowTools : []),
  ];
  const seenAlways = new Set();
  for (const name of alwaysTools) {
    const action = toolAction(name);
    if (!action || MUTATING_ALWAYS_ALLOW_SKIP.has(action) || seenAlways.has(action)) continue;
    seenAlways.add(action);
    compat.push({ action, resource: '*', effect: 'allow' });
  }

  const doomFallback = normalizeEffect(config?.execution?.doom_loop);
  const doomLoopRules = doomFallback ? [{ action: 'doom_loop', resource: '*', effect: doomFallback }] : [];

  const memories = Array.isArray(sessionAllows)
    ? sessionAllows.map((rule) => ({ ...rule, savedApproval: true }))
    : [];
  return mergeRules(compat, baseline, doomLoopRules, userRules, memories, shellDenies);
}

export function toolAction(toolName) {
  const name = String(toolName || '').trim().toLowerCase();
  if (!name) return '';
  if (name === 'delete') return 'delete';
  if (EDIT_TOOLS.has(name)) return 'edit';
  if (READ_TOOLS.has(name) || name.startsWith('read_')) return 'read';
  if (name === 'web_fetch' || name === 'webfetch') return 'webfetch';
  if (name === 'web_search' || name === 'websearch') return 'websearch';
  if (name === 'run' || name === 'bash' || name === 'shell' || name === 'powershell' || name === 'pwsh') return 'shell';
  return normalizeAction(name);
}

export function mutationPaths(toolName, args = {}, parsedPatch) {
  const name = String(toolName || '').trim();
  if (name === 'apply_patch') {
    return (parsedPatch ?? parsePatchText(args.patch_text ?? args.input))
      .flatMap((item) => [item.path, item.movePath]).filter(Boolean);
  }
  if (name === 'delete') {
    return [args?.path || args?.file || args?.file_path || args?.target];
  }
  if (name === 'edit') {
    return [args?.path || args?.file_path || args?.ast_target?.path];
  }
  if (name === 'write' || name === 'create') {
    return [args?.path || args?.file_path || args?.file];
  }
  if (name === 'read' || READ_TOOLS.has(name)) {
    return [args?.path || args?.file_path || args?.file || args?.target || args?.ast_target?.path
      || args?.directory || args?.dir || args?.cwd];
  }
  return [];
}

function evaluateShell(rules, parsed, { platform } = {}) {
  const resources = [];
  const saves = [];
  const commands = parsed.commands.filter((command) => {
    if (!(DIRECTORY_ONLY_SKIP && command.directoryOnly)) return true;
    return evaluate(rules, 'shell', command.matchResource || command.resource, { platform }).effect === 'deny';
  });
  for (const command of commands) {
    const resource = command.matchResource || command.resource;
    resources.push(resource);
    if (command.save) saves.push(command.save);
  }
  if (resources.length === 0 && parsed.ok) {
    // e.g. a lone `cd sub` inside the workspace: nothing to ask.
    return { effect: 'allow', resources: [], saves: [] };
  }
  if (resources.length === 0) {
    return { effect: 'ask', resources: [parsed.commands[0]?.resource || '*'], saves: [] };
  }

  const decisions = resources.map((resource, index) => {
    const command = commands[index];
    const base = evaluate(rules, 'shell', resource, { platform });
    if (!command.writeRedirect || base.effect === 'deny') return base;
    // Redirects narrow allows only. Preserve denies on both the executable
    // invocation and the original expression including its destination.
    const invocation = command.words.join(' ');
    if (invocation && invocation !== resource) {
      const original = evaluate(rules, 'shell', invocation, { platform });
      if (original.effect === 'deny') return original;
    }
    return evaluateMatchingRules(rules, (rule) => wildcardMatch('shell', rule.action)
      && redirectSafeMatch(command.resource, rule.resource, true)) || { effect: 'ask' };
  });
  const denyRule = decisions.find((rule) => rule.effect === 'deny');
  const effect = denyRule ? 'deny' : decisions.some((rule) => rule.effect === 'ask') ? 'ask' : 'allow';
  return { effect, resources, saves, denyRule };
}

/**
 * Decide allow / ask / deny for one tool call.
 * Hard-denies (dangerous patterns) are applied by the caller, not here.
 */
export function resolveToolPermission({
  toolName,
  args = {},
  config = {},
  workspaceRoot = process.cwd(),
  platform = process.platform,
  sessionAllows = [],
  executionMode = '',
  alwaysAllowTools = [],
  shellName,
  outsideWorkspace = false,
  isDoomLoop = false,
  isSandboxEscalation = false,
  allowAllCommands = false,
} = {}) {
  const rules = buildRuleset(config, { sessionAllows, executionMode, alwaysAllowTools, allowAllCommands });
  const shell = shellName || (platform === 'win32' ? 'powershell' : (config?.shell?.default || 'bash'));

  if (isDoomLoop) {
    const effect = evaluateAll(rules, 'doom_loop', [String(toolName || '*')], { platform });
    return {
      action: 'doom_loop',
      effect,
      resources: [String(toolName || '*')],
      saves: ['*'],
      rules,
    };
  }

  const action = toolAction(toolName);
  if (action === 'shell') {
    const command = String(args?.command || '');
    const pathApi = isPowerShellName(shell) ? path.win32 : path.posix;
    const externalPaths = inspectShellCommandPaths({
      command, shell, workspaceRoot: pathApi.resolve(workspaceRoot), allowedRoots: [workspaceRoot],
    }).outside.map(({ resolved }) => resolved);
    if (outsideWorkspace && !externalPaths.length) externalPaths.push('*');
    const externalDeny = externalPaths
      .map((resource) => evaluate(rules, 'external_directory', resource.replace(/\\/g, '/'), { platform }))
      .find(({ effect }) => effect === 'deny');
    if (externalDeny) {
      return { action: 'external_directory', effect: 'deny', resources: externalPaths, saves: [], rules, denyRule: externalDeny };
    }
    const parsed = parseShellCommand(command, { shell, powershell: isPowerShellName(shell) });
    if (!parsed.ok) {
      // Unverifiable command: deny if any shell deny exists, otherwise ask (never auto-allow, never save).
      const hasDeny = rules.some((rule) => rule.effect === 'deny'
        && ['shell', 'external_directory', '*'].includes(rule.action));
      return {
        action: 'shell',
        effect: hasDeny ? 'deny' : 'ask',
        resources: [String(args?.command || '')],
        saves: [],
        rules,
        opaque: true,
        reason: parsed.reason,
      };
    }
    const shellDecision = evaluateShell(rules, parsed, { platform });
    const needsEscalation = isSandboxEscalation && shellDecision.effect !== 'deny';
    const effect = needsEscalation ? 'ask' : shellDecision.effect;
    return {
      action: 'shell',
      effect,
      resources: shellDecision.resources,
      saves: needsEscalation ? [] : shellDecision.saves,
      ...(needsEscalation ? { reason: 'sandbox_escalation' } : {}),
      denyRule: shellDecision.denyRule,
      rules,
      parsed,
    };
  }

  let patch;
  if (toolName === 'apply_patch') {
    try {
      patch = parsePatchText(args.patch_text ?? args.input);
    } catch {
      return { action, effect: 'deny', resources: [], saves: [], rules, reason: 'invalid_patch' };
    }
  }
  const paths = mutationPaths(toolName, args, patch)
    .map((item) => String(item || '').trim()).filter(Boolean);
  const resources = paths.length ? paths : ['*'];
  let effect = evaluateAll(rules, action || toolName, resources, { platform });
  const removed = patch?.filter((item) => item.type === 'delete' || item.type === 'move').map((item) => item.path);
  if (removed?.length && evaluateAll(rules, 'delete', removed, { platform }) === 'deny') {
    return { action: 'delete', effect: 'deny', resources: removed, saves: [], rules };
  }
  const outside = outsideWorkspace || paths.some((item) => !isWithinWorkspace(workspaceRoot, item));
  let externalReadRoot;
  if (outside && (action === 'edit' || action === 'delete' || action === 'read')) {
    const targets = paths.length ? paths.map((item) => path.resolve(workspaceRoot, item)) : ['*'];
    const rule = action === 'read' && targets.length === 1
      ? evaluate(rules, 'external_directory', targets[0], { platform }) : null;
    const external = rule?.effect ?? evaluateAll(rules, 'external_directory', targets, { platform });
    // Session files are already reachable by the file tools. Skip only the
    // default external prompt, never a read restriction or user-defined ask.
    if (external === 'deny') effect = 'deny';
    if (external === 'ask' && effect === 'allow'
        && !(rule === DEFAULT_EXTERNAL_ASK && isSessionReadFile(config, targets[0]))) effect = 'ask';
    if (rule?.effect === 'allow') {
      const root = rule.resource.replace(/[\\/]\*$/, path.sep);
      // Only an explicit absolute directory may supply a file-tool root.
      // A catch-all allow never widens the file system fence.
      if (rule.action === 'external_directory' && path.isAbsolute(root) && !/[*?]/.test(root)
          && isWithinWorkspace(root, targets[0])) externalReadRoot = path.resolve(root);
    }
  }
  return {
    action: action || toolName,
    ...(externalReadRoot && { externalReadRoot }),
    effect,
    resources,
    saves: action === 'edit' || action === 'delete' || action === 'read'
      ? resources.map((resource) => resource)
      : ['*'],
    rules,
  };
}

export function alwaysAllowRules(action, saves = []) {
  return (Array.isArray(saves) ? saves : [saves])
    .map((resource) => String(resource || '').trim())
    .filter(Boolean)
    .map((resource) => ({ action, resource, effect: 'allow' }));
}

export function permissionReplyFromDecision(decision, approved) {
  if (decision === 'always') return 'always';
  if (decision === 'once' || approved === true) return 'once';
  return 'reject';
}

export function permissionErrorMessage(decision = {}) {
  if (decision.reason === 'invalid_patch') return 'Invalid patch. Check the patch format and file headers before retrying.';
  const action = decision.action || 'permission';
  const resources = Array.isArray(decision.resources) ? decision.resources.filter(Boolean).join(', ') : '';
  if (decision.effect === 'deny' && decision.opaque) {
    return `Permission ${action} cannot be checked (${decision.reason || 'opaque command'}) because a deny rule is configured. Rewrite the command without eval or other dynamic execution.`;
  }
  if (decision.effect === 'deny') {
    const matched = decision.denyRule;
    // A matched rule can itself be an exact command containing credentials.
    const reason = `Permission denied: ${action}`;
    const safePattern = matched?.action === 'shell' && DESTRUCTIVE_SHELL_DENIES.includes(matched.resource);
    return safePattern ? `${reason}. Matched deny rule: shell ${matched.resource}` : reason;
  }
  return resources
    ? `Permission ${action} needs approval, and nobody is present to give it (${resources})`
    : `Permission ${action} needs approval, and nobody is present to give it`;
}

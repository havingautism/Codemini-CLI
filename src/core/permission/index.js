/**
 * Codemini permission engine, modelled on OpenCode v2.4.3.
 *
 * User-facing config keeps the v1 `permission` object (bash/edit/webfetch/...)
 * and also accepts a v2 `permissions` array. Evaluation is last-match-wins.
 */

import path from 'node:path';
import { defaultRules, DEPRECATED_SETTINGS, DESTRUCTIVE_SHELL_DENIES, READONLY_SHELL_ALLOWS, ROUTINE_SHELL_ALLOWS } from './defaults.js';
import { evaluate, evaluateAll, fromConfig, mergeRules, normalizeAction, normalizeEffect } from './evaluate.js';
import { isPowerShellName, parseShellCommand, redirectSafeMatch } from './shell-parse.js';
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

export function buildRuleset(config = {}, { sessionAllows = [], executionMode = '', approvalMode, alwaysAllowTools = [] } = {}) {
  const mode = approvalMode || resolveApprovalMode(config);
  const planReadOnly = isPlanReadOnlyMode(config, executionMode);
  const userRules = mergeRules(fromConfig(config?.permission), fromConfig(config?.permissions));
  const baseline = hasExplicitPermissionConfig(config)
    ? [
        { action: 'doom_loop', resource: '*', effect: 'ask' },
        { action: 'external_directory', resource: '*', effect: 'ask' },
        ...userRules,
      ]
    : mergeRules(defaultRules({ approvalMode: mode, planReadOnly }), userRules);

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

  const doomFallback = normalizeEffect(config?.execution?.doom_loop ?? config?.permission?.doom_loop);
  if (doomFallback && !userRules.some((rule) => rule.action === 'doom_loop')) {
    compat.push({ action: 'doom_loop', resource: '*', effect: doomFallback });
  }

  const memories = Array.isArray(sessionAllows) ? sessionAllows : [];
  const modeOverlays = [];
  const runtimeMode = String(executionMode || config?.execution?.mode || '').toLowerCase();
  // `plan` is the internal name for Coding mode (normal = Daily, crew = Crew).
  // It used to dump write/run into always_allow_tools. Keep that writable
  // overlay for plan and crew: allow workspace edits and non-destructive
  // shell, still deny destructive prefixes, and ask before delete / doom_loop.
  // Approval tightness is `execution.approval_mode`, not this work-mode overlay.
  if ((runtimeMode === 'plan' || runtimeMode === 'crew') && !planReadOnly) {
    modeOverlays.push(
      { action: '*', resource: '*', effect: 'allow' },
      { action: 'delete', resource: '*', effect: 'ask' },
      { action: 'webfetch', resource: '*', effect: 'ask' },
      { action: 'doom_loop', resource: '*', effect: 'ask' },
      { action: 'external_directory', resource: '*', effect: 'ask' },
      ...DESTRUCTIVE_SHELL_DENIES.map((resource) => ({ action: 'shell', resource, effect: 'deny' })),
    );
  }
  return mergeRules(baseline, compat, modeOverlays, memories);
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

export function mutationPaths(toolName, args = {}) {
  const name = String(toolName || '').trim();
  if (name === 'apply_patch') {
    const patchText = String(args?.patch_text || args?.patch || args?.input || '');
    return [
      ...patchText.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm),
      ...patchText.matchAll(/^\*\*\* Move to: (.+)$/gm),
    ].map((match) => String(match[1] || '').trim()).filter(Boolean);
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
    return [args?.path || args?.file_path || args?.file || args?.target];
  }
  return [];
}

function evaluateShell(rules, parsed, { platform } = {}) {
  const resources = [];
  const saves = [];
  for (const command of parsed.commands) {
    if (DIRECTORY_ONLY_SKIP && command.directoryOnly) continue;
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

  const effects = resources.map((resource, index) => {
    const writeRedirect = parsed.commands.filter((command) => !(DIRECTORY_ONLY_SKIP && command.directoryOnly))[index]?.writeRedirect;
    if (!writeRedirect) return evaluate(rules, 'shell', resource, { platform }).effect;
    // Restrict prefix allows so `git status *` cannot bless `git status > file`.
    const matches = (Array.isArray(rules) ? rules : []).filter((rule) => {
      if (!wildcardMatch('shell', rule.action) && !wildcardMatch('shell', rule.action === '*' ? '*' : rule.action)) {
        // action match: also allow action '*'
      }
      const actionHit = wildcardMatch('shell', rule.action);
      if (!actionHit) return false;
      return redirectSafeMatch(resource, rule.resource, true);
    });
    const last = matches.length ? matches[matches.length - 1] : null;
    return last?.effect || 'ask';
  });
  const effect = effects.includes('deny') ? 'deny' : effects.includes('ask') ? 'ask' : 'allow';
  return { effect, resources, saves };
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
  approvalMode,
  alwaysAllowTools = [],
  shellName,
  outsideWorkspace = false,
  isDoomLoop = false,
  isSandboxEscalation = false,
} = {}) {
  const rules = buildRuleset(config, { sessionAllows, executionMode, approvalMode, alwaysAllowTools });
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

  if (isSandboxEscalation && resolveApprovalMode(config) !== 'full_access') {
    return {
      action: 'shell',
      effect: 'ask',
      resources: [String(args?.sandbox_permissions || 'danger-full-access')],
      saves: [],
      rules,
      reason: 'sandbox_escalation',
    };
  }

  const action = toolAction(toolName);
  if (action === 'shell') {
    const parsed = parseShellCommand(String(args?.command || ''), { shell, powershell: isPowerShellName(shell) });
    if (!parsed.ok) {
      // Unverifiable command: deny if any shell deny exists, otherwise ask (never auto-allow, never save).
      const hasDeny = (rules || []).some((rule) => rule.action === 'shell' && rule.effect === 'deny'
        || (rule.action === '*' && rule.effect === 'deny'));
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
    const externalPaths = [];
    if (outsideWorkspace) externalPaths.push('*');
    const external = externalPaths.length
      ? evaluateAll(rules, 'external_directory', externalPaths, { platform })
      : 'allow';
    const effect = [shellDecision.effect, external].includes('deny')
      ? 'deny'
      : [shellDecision.effect, external].includes('ask')
        ? 'ask'
        : 'allow';
    return {
      action: 'shell',
      effect,
      resources: shellDecision.resources,
      saves: shellDecision.saves,
      rules,
      parsed,
    };
  }

  const paths = mutationPaths(toolName, args).map((item) => String(item || '').trim()).filter(Boolean);
  const resources = paths.length ? paths : ['*'];
  let effect = evaluateAll(rules, action || toolName, resources, { platform });
  const outside = outsideWorkspace || paths.some((item) => !isWithinWorkspace(workspaceRoot, item));
  if (outside && (action === 'edit' || action === 'delete' || action === 'read')) {
    const external = evaluateAll(rules, 'external_directory', paths.length ? paths.map((item) => path.resolve(workspaceRoot, item)) : ['*'], { platform });
    if (external === 'deny' || (external === 'ask' && effect === 'allow')) effect = external === 'deny' ? 'deny' : 'ask';
    if (external === 'deny') effect = 'deny';
  }
  return {
    action: action || toolName,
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
  const action = decision.action || 'permission';
  const resources = Array.isArray(decision.resources) ? decision.resources.filter(Boolean).join(', ') : '';
  if (decision.effect === 'deny' && decision.opaque) {
    return `Permission ${action} cannot be checked (${decision.reason || 'opaque command'}) because a deny rule is configured. Rewrite the command without eval or other dynamic execution.`;
  }
  if (decision.effect === 'deny') {
    return resources ? `Permission denied: ${action} (${resources})` : `Permission denied: ${action}`;
  }
  return resources
    ? `Permission ${action} needs approval, and nobody is present to give it (${resources})`
    : `Permission ${action} needs approval, and nobody is present to give it`;
}

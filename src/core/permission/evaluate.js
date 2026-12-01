/**
 * Last-match-wins permission evaluation, following OpenCode v2.4.3
 * packages/core/src/permission/policy.ts and packages/core/src/config/normalize.ts
 * (migratePermissions / normalizeAction). MIT, Copyright (c) 2025 opencode.
 *
 * Defaults: if no rule matches, the effect is "ask".
 * Multiple resources combine under deny > ask > allow.
 */

import { isUniversalPattern, match as wildcardMatch } from './wildcard.js';

export const EFFECTS = Object.freeze(['allow', 'deny', 'ask']);
export const PATH_ACTIONS = Object.freeze(['external_directory', 'read', 'edit']);

/** v1 key names → v2 action names (OpenCode ConfigMigrateV1.normalizeAction). */
export function normalizeAction(action) {
  const name = String(action || '').trim();
  if (name === 'write' || name === 'patch' || name === 'apply_patch' || name === 'create' || name === 'delete') {
    return name === 'delete' ? 'delete' : 'edit';
  }
  if (name === 'task') return 'subagent';
  if (name === 'bash' || name === 'run' || name === 'powershell' || name === 'pwsh' || name === 'cmd') return 'shell';
  if (name === 'web_fetch') return 'webfetch';
  if (name === 'web_search') return 'websearch';
  return name;
}

/**
 * Convert a v1 `permission` object (or a v2 rules array, or a single effect string)
 * into an ordered ruleset. Object key order is preserved (last-match-wins).
 */
export function fromConfig(permission) {
  if (permission == null) return [];
  if (typeof permission === 'string') {
    const effect = normalizeEffect(permission);
    return effect ? [{ action: '*', resource: '*', effect }] : [];
  }
  if (Array.isArray(permission)) {
    return permission.flatMap((rule) => {
      if (!rule || typeof rule !== 'object') return [];
      const effect = normalizeEffect(rule.effect ?? rule.action);
      const action = normalizeAction(rule.action ?? rule.permission ?? '*');
      const resource = String(rule.resource ?? rule.pattern ?? '*');
      // v1-style array items used `action` for allow/deny/ask and `permission` for the tool.
      if (rule.permission && EFFECTS.includes(String(rule.action || '').toLowerCase())) {
        return [{ action: normalizeAction(rule.permission), resource, effect: normalizeEffect(rule.action) }];
      }
      return effect ? [{ action, resource, effect }] : [];
    });
  }
  if (typeof permission !== 'object') return [];
  const rules = [];
  for (const [key, raw] of Object.entries(permission)) {
    const action = normalizeAction(key);
    if (typeof raw === 'string') {
      const effect = normalizeEffect(raw);
      if (effect) rules.push({ action, resource: '*', effect });
      continue;
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    for (const [resource, value] of Object.entries(raw)) {
      const effect = normalizeEffect(value);
      if (effect) rules.push({ action, resource, effect });
    }
  }
  return rules;
}

export function normalizeEffect(value) {
  const effect = String(value || '').trim().toLowerCase();
  return EFFECTS.includes(effect) ? effect : undefined;
}

export function ignoresCase(action, resource, platform = process.platform) {
  if (!PATH_ACTIONS.includes(action)) return false;
  if (platform === 'darwin' || platform === 'win32') return true;
  return resource !== undefined && /^[a-z][a-z0-9-]{1,62}:(?:[A-Za-z]:\/|\/\/)/.test(resource);
}

export function evaluate(rules, action, resource, { platform = process.platform } = {}) {
  const ignoreCase = ignoresCase(action, resource, platform);
  const match = evaluateMatchingRules(rules, (rule) => wildcardMatch(action, rule.action)
    && wildcardMatch(resource, rule.resource, ignoreCase));
  return match || { action, resource: '*', effect: 'ask' };
}

export function evaluateMatchingRules(rules, matches) {
  const list = Array.isArray(rules) ? rules : [];
  const rule = list.findLast((candidate) => !candidate.savedApproval && matches(candidate));
  if (rule && rule.effect !== 'ask') return rule;
  return list.findLast((candidate) => candidate.savedApproval && candidate.effect === 'allow' && matches(candidate)) || rule;
}

export function evaluateAll(rules, action, resources, options) {
  const items = resources.length > 0 ? resources : ['*'];
  const effects = items.map((resource) => evaluate(rules, action, resource, options).effect);
  if (effects.includes('deny')) return 'deny';
  if (effects.includes('ask')) return 'ask';
  return 'allow';
}

export function mergeRules(...rulesets) {
  return rulesets.flatMap((set) => (Array.isArray(set) ? set : []));
}

export { isUniversalPattern };

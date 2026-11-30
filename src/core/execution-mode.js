/**
 * Canonical execution.mode values:
 *   normal   — Daily
 *   code     — Coding (historical aliases: plan, coding, spec)
 *   crew     — Crew
 *   planning — read-only planning (alias: explore-plan)
 *
 * `execution.approval_mode` (review / auto / full_access) is a separate switch.
 */

export const EXECUTION_MODES = Object.freeze(['normal', 'code', 'crew', 'planning']);
export const CODING_MODE_ALIASES = Object.freeze(['code', 'plan', 'coding', 'spec']);

export function normalizeExecutionMode(mode) {
  const normalized = String(mode || 'normal').toLowerCase().replace(/_/g, '-');
  if (normalized === 'crew') return 'crew';
  if (normalized === 'planning' || normalized === 'explore-plan') return 'planning';
  if (CODING_MODE_ALIASES.includes(normalized)) return 'code';
  if (normalized === 'normal' || normalized === 'daily') return 'normal';
  return 'normal';
}

export function isCodingExecutionMode(mode) {
  return normalizeExecutionMode(mode) === 'code';
}

export function usesEngineeringRuntime(mode) {
  const canonical = normalizeExecutionMode(mode);
  return canonical === 'code' || canonical === 'crew';
}

export function isExecutionModeInput(value) {
  const normalized = String(value || '').trim().toLowerCase().replace(/_/g, '-');
  return ['normal', 'daily', 'plan', 'code', 'coding', 'spec', 'crew'].includes(normalized);
}

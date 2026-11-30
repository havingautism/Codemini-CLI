/**
 * Wildcard matcher ported from OpenCode v2.4.3
 * packages/core/src/util/wildcard.ts (commit 4e517ca). MIT, Copyright (c) 2025 opencode.
 *
 * Windows always matches without case; `ignoreCase` extends that to other callers.
 * A pattern ending in ` *` also matches the bare string without a trailing argument.
 */

export function match(input, pattern, ignoreCase = false) {
  const normalized = String(input || '').replaceAll('\\', '/');
  let escaped = String(pattern || '')
    .replaceAll('\\', '/')
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');

  if (escaped.endsWith(' .*')) escaped = escaped.slice(0, -3) + '( .*)?';

  return new RegExp('^' + escaped + '$', process.platform === 'win32' || ignoreCase ? 'si' : 's').test(normalized);
}

export function isUniversalPattern(pattern) {
  return /^\*+(?: \*)?$/.test(String(pattern || ''));
}

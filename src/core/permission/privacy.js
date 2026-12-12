import { redactSecretValues } from '../memory-policy.js';

// Apply to review messages, never to arguments passed to the executor.
export function redactReviewText(value) {
  return redactSecretValues(value)
    .replace(/(\b(?:api[_-]?key|access[_-]?token|token|secret|password|passwd)\s+)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1[REDACTED]')
    .replace(/(https?:\/\/)[^/\s:@]+:[^@\s]+@/gi, '$1[REDACTED]@');
}

export function reviewFeedback(value, command) {
  const text = String(value || '');
  return redactReviewText(command ? text.replaceAll(command, '[command]') : text);
}

export function storedShellInput(input, status) {
  if (status === 'blocked' || status === 'aborted') return {};
  if (!input || typeof input !== 'object') return {};
  const command = String(input.command || '');
  if (redactReviewText(command) !== command) return { command: '[REDACTED]' };
  return Object.fromEntries(Object.entries(input).map(([key, value]) => [
    key, typeof value === 'string' ? redactReviewText(value) : value,
  ]));
}

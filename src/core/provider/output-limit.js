export const ANTHROPIC_DEFAULT_MAX_OUTPUT_TOKENS = 16_384;

export function normalizeMaxOutputTokens(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return undefined;
  const limit = Number(value);
  return Number.isSafeInteger(limit) && limit > 0 ? limit : undefined;
}

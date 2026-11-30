// Output-token limit for a model request.
//
// Without max_tokens an OpenAI-compatible gateway applies its own default,
// which can be far below what the model supports: DeepSeek answers with at
// most 8192 tokens unless asked for more, so a large `write` is cut off
// mid-JSON. opencode sends min(models.dev limit.output, 32000) on every
// request (v1.4.9 packages/opencode/src/provider/transform.ts:20,1008-1010);
// Claude Code sends a per-model default that CLAUDE_CODE_MAX_OUTPUT_TOKENS
// overrides. Codemini does the same: `model.max_output_tokens` wins, then
// this table, capped at OUTPUT_TOKEN_MAX. Unknown models keep the gateway
// default so a gateway with a smaller ceiling is never sent a value it rejects.

export const OUTPUT_TOKEN_MAX = 32_000;
export const ANTHROPIC_DEFAULT_OUTPUT_TOKENS = 16_384;

// limit.output from models.dev (https://models.dev/api.json, fetched
// 2026-11-30). api.deepseek.com accepts max_tokens in [1, 393216];
// deepseek-chat is served by deepseek-flash.
const KNOWN_OUTPUT_LIMITS = [
  { pattern: /^(?:deepseek\/)?deepseek-(?:chat|flash|v4(?:\.\d+)?-(?:pro|flash))(?:[-.:].*)?$/i, output: 393_216 },
];

function positiveInteger(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
}

export function knownModelOutputLimit(model) {
  const id = String(model || '').trim();
  if (!id) return 0;
  return KNOWN_OUTPUT_LIMITS.find((entry) => entry.pattern.test(id))?.output || 0;
}

/**
 * max_tokens for a model request, or undefined to leave the gateway default.
 * Order: config `model.max_output_tokens` (explicit, not capped), the known
 * model limit capped at OUTPUT_TOKEN_MAX, then the Anthropic SDK default.
 */
export function resolveMaxOutputTokens({ config = {}, model = '', sdkProvider } = {}) {
  const configured = positiveInteger(config?.model?.max_output_tokens);
  if (configured) return configured;
  const known = knownModelOutputLimit(model || config?.model?.name);
  if (known) return Math.min(known, OUTPUT_TOKEN_MAX);
  const provider = String(sdkProvider ?? config?.sdk?.provider ?? '').trim().toLowerCase();
  return provider === 'anthropic' ? ANTHROPIC_DEFAULT_OUTPUT_TOKENS : undefined;
}

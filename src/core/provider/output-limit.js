// Output-token limit sent with every model request.
//
// Without max_tokens an OpenAI-compatible gateway applies its own default,
// which can be far below what the model supports: DeepSeek answers with at
// most 8192 tokens unless asked for more, so a large `write` is cut off
// mid-JSON. Like other agents, Codemini sends one fixed limit and has no
// setting for it: opencode sends min(model limit, 32000)
// (v1.4.9 packages/opencode/src/provider/transform.ts:20,1008-1010) and
// Claude Code falls back to 32000 for models it does not know.
export const DEFAULT_MAX_OUTPUT_TOKENS = 32_000;

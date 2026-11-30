import test from 'node:test';
import assert from 'node:assert/strict';

import {
  OUTPUT_TOKEN_MAX,
  knownModelOutputLimit,
  resolveMaxOutputTokens,
} from '../src/core/provider/output-limit.js';
import { createChatCompletion, createChatCompletionStream } from '../src/core/provider/openai-compatible.js';
import { createToolRuntime } from '../src/core/tool-runtime.js';
import { runAgentLoop } from '../src/core/agent-loop.js';

test('resolveMaxOutputTokens: config override, known model limit capped, otherwise gateway default', () => {
  assert.equal(resolveMaxOutputTokens({ config: { model: { max_output_tokens: 12345 } }, model: 'deepseek-chat' }), 12345);
  assert.equal(resolveMaxOutputTokens({ config: { model: { max_output_tokens: '20000' } }, model: 'unknown' }), 20000);
  assert.equal(resolveMaxOutputTokens({ model: 'deepseek-chat' }), OUTPUT_TOKEN_MAX);
  assert.equal(resolveMaxOutputTokens({ model: 'deepseek-v4-pro' }), OUTPUT_TOKEN_MAX);
  assert.equal(resolveMaxOutputTokens({ config: { model: { name: 'deepseek-flash' } } }), OUTPUT_TOKEN_MAX);
  assert.equal(resolveMaxOutputTokens({ model: 'some-local-model' }), undefined);
  assert.equal(resolveMaxOutputTokens({ model: 'claude-x', sdkProvider: 'anthropic' }), 16384);
  assert.equal(resolveMaxOutputTokens({ config: { model: { max_output_tokens: 0 } }, model: 'gpt-x' }), undefined);
  assert.equal(knownModelOutputLimit('deepseek-chat'), 393216);
  assert.equal(knownModelOutputLimit('deepseek-reasoner-ish'), 0);
});

test('OpenAI-compatible payload carries the resolved output limit', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const bodies = [];
  globalThis.fetch = async (url, options) => {
    bodies.push({ url: String(url), body: JSON.parse(options.body) });
    return Response.json({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] });
  };
  const base = { apiKey: 'k', messages: [{ role: 'user', content: 'hi' }], maxRetries: 0 };
  await createChatCompletion({ ...base, baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', maxTokens: 32000 });
  await createChatCompletion({ ...base, baseUrl: 'https://api.openai.com/v1', model: 'gpt-x', maxTokens: 4000 });
  await createChatCompletion({ ...base, baseUrl: 'https://gw.example/v1', model: 'm' });
  await createChatCompletion({ ...base, baseUrl: 'https://gw.example/v1', model: 'm', maxTokens: 999, payloadExtras: { max_tokens: 256 } });
  assert.equal(bodies[0].body.max_tokens, 32000);
  assert.equal(bodies[1].body.max_completion_tokens, 4000);
  assert.equal(bodies[1].body.max_tokens, undefined);
  assert.equal('max_tokens' in bodies[2].body, false);
  assert.equal(bodies[3].body.max_tokens, 256);

  globalThis.fetch = async () => new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', {
    status: 200, headers: { 'content-type': 'text/event-stream' },
  });
  let streamed;
  await createChatCompletionStream({ ...base, baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', maxTokens: 32000, onPayloadPrepared: (p) => { streamed = p; } });
  assert.equal(streamed.max_tokens, 32000);
});

function writeRuntime(writes) {
  return createToolRuntime({
    definitions: [{
      type: 'function',
      function: {
        name: 'write',
        parameters: {
          type: 'object',
          properties: { file_path: { type: 'string' }, content: { type: 'string' } },
          required: ['file_path', 'content'],
        },
      },
    }],
    handlers: { write: async (args) => { writes.push(args); return { ok: true, path: args.file_path }; } },
  });
}

const big = 'x'.repeat(20000);
const truncatedRaw = JSON.stringify({ file_path: 'src/units.js', content: big }).slice(0, 18000);

test('a resend of a truncated write to the same path is refused before execution', async () => {
  const writes = [];
  const runtime = writeRuntime(writes);
  const toolMessages = [];
  const responses = [
    { text: '', finishReason: 'length', toolCalls: [{ id: 'w1', name: 'write', arguments: truncatedRaw, argumentsComplete: false }] },
    { text: '', finishReason: 'tool_calls', toolCalls: [{ id: 'w2', name: 'write', arguments: JSON.stringify({ file_path: '/repo/src/units.js', content: big.slice(0, 19000) }) }] },
    { text: '', finishReason: 'tool_calls', toolCalls: [{ id: 'w3', name: 'write', arguments: JSON.stringify({ file_path: 'src/units.js', content: 'export {};\n' }) }] },
    { text: 'done', toolCalls: [] },
  ];
  let i = 0;
  const result = await runAgentLoop({
    systemPrompt: 'test', userPrompt: 'write it', model: 'm', toolRuntime: runtime,
    approvalMode: 'full_access', skipAnalysisNudge: true, config: { memory: { enabled: false } },
    requestCompletion: async () => responses[i++],
    onEvent: (event) => { if (event.type === 'tool:result') toolMessages.push(event); },
  });
  assert.equal(result.text, 'done');
  assert.equal(writes.length, 1, 'only the small skeleton write runs');
  assert.equal(writes[0].content, 'export {};\n');
  assert.match(toolMessages[0].content, /Truncated tool arguments for write/);
  assert.match(toolMessages[1].content, /TRUNCATED_WRITE_RETRY/);
  assert.equal(toolMessages[1].error, true);
});

test('the truncated-write guard ignores other paths and much smaller rewrites', () => {
  const runtime = writeRuntime([]);
  runtime.beginModelResponse([{ id: 'a', name: 'write', arguments: truncatedRaw, argumentsComplete: false }], { completionTruncated: true });
  const other = runtime.beginModelResponse([{ id: 'b', name: 'write', arguments: JSON.stringify({ file_path: 'src/other.js', content: big }) }]);
  assert.equal(other.calls[0].args._truncated_retry, undefined);
  const smaller = runtime.beginModelResponse([{ id: 'c', name: 'write', arguments: JSON.stringify({ file_path: 'src/units.js', content: big.slice(0, 5000) }) }]);
  assert.equal(smaller.calls[0].args._truncated_retry, undefined);
  // The smaller rewrite clears the record, so a later full-size write is allowed again.
  const later = runtime.beginModelResponse([{ id: 'd', name: 'write', arguments: JSON.stringify({ file_path: 'src/units.js', content: big }) }]);
  assert.equal(later.calls[0].args._truncated_retry, undefined);
});

import test from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_MAX_OUTPUT_TOKENS } from '../src/core/provider/output-limit.js';
import { createChatCompletion, createChatCompletionStream } from '../src/core/provider/openai-compatible.js';
import { createChatCompletion as createAnthropicCompletion } from '../src/core/provider/anthropic.js';
import { createToolRuntime } from '../src/core/tool-runtime.js';
import { runAgentLoop } from '../src/core/agent-loop.js';

test('every request carries one fixed output limit of 32000', () => {
  assert.equal(DEFAULT_MAX_OUTPUT_TOKENS, 32000);
});

test('OpenAI-compatible payload carries 32000 unless a caller sets its own limit', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const bodies = [];
  globalThis.fetch = async (url, options) => {
    bodies.push({ url: String(url), body: JSON.parse(options.body) });
    return Response.json({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] });
  };
  const base = { apiKey: 'k', messages: [{ role: 'user', content: 'hi' }], maxRetries: 0 };
  await createChatCompletion({ ...base, baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' });
  await createChatCompletion({ ...base, baseUrl: 'https://gw.example/v1', model: 'some-unknown-model' });
  await createChatCompletion({ ...base, baseUrl: 'https://api.openai.com/v1', model: 'gpt-x' });
  await createChatCompletion({ ...base, baseUrl: 'https://gw.example/v1', model: 'm', maxTokens: 256 });
  await createChatCompletion({ ...base, baseUrl: 'https://gw.example/v1', model: 'm', payloadExtras: { max_tokens: 4096 } });
  assert.equal(bodies[0].body.max_tokens, 32000);
  assert.equal(bodies[1].body.max_tokens, 32000);
  assert.equal(bodies[2].body.max_completion_tokens, 32000);
  assert.equal('max_tokens' in bodies[2].body, false);
  assert.equal(bodies[3].body.max_tokens, 256);
  assert.equal(bodies[4].body.max_tokens, 4096);

  globalThis.fetch = async () => new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', {
    status: 200, headers: { 'content-type': 'text/event-stream' },
  });
  let streamed;
  await createChatCompletionStream({ ...base, baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', onPayloadPrepared: (p) => { streamed = p; } });
  assert.equal(streamed.max_tokens, 32000);
});

test('Anthropic payload defaults to 32000 as well', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  let body;
  globalThis.fetch = async (_url, options) => {
    body = JSON.parse(options.body);
    return Response.json({ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
  };
  await createAnthropicCompletion({ baseUrl: 'https://api.anthropic.com', apiKey: 'k', model: 'claude-x', messages: [{ role: 'user', content: 'hi' }], maxRetries: 0 });
  assert.equal(body.max_tokens, 32000);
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

import test from 'node:test';
import assert from 'node:assert/strict';

import { createChatCompletion, createChatCompletionStream } from '../src/core/provider/openai-compatible.js';
import { createChatCompletion as createAnthropicCompletion } from '../src/core/provider/anthropic.js';
import { createToolRuntime } from '../src/core/tool-runtime.js';
import { runAgentLoop } from '../src/core/agent-loop.js';

test('OpenAI-compatible output limit is optional and supports per-request overrides', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const bodies = [];
  globalThis.fetch = async (url, options) => {
    bodies.push({ url: String(url), body: JSON.parse(options.body) });
    return Response.json({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] });
  };
  const base = { apiKey: 'k', messages: [{ role: 'user', content: 'hi' }], maxRetries: 0 };
  await createChatCompletion({ ...base, baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', maxTokens: 32000 });
  await createChatCompletion({ ...base, baseUrl: 'https://gw.example/v1', model: 'some-unknown-model' });
  await createChatCompletion({ ...base, baseUrl: 'https://api.openai.com/v1', model: 'gpt-x', maxTokens: 4096 });
  await createChatCompletion({ ...base, baseUrl: 'https://gw.example/v1', model: 'm', maxTokens: 256 });
  await createChatCompletion({ ...base, baseUrl: 'https://gw.example/v1', model: 'm', payloadExtras: { max_tokens: 4096 } });
  assert.equal(bodies[0].body.max_tokens, 32000);
  assert.equal('max_tokens' in bodies[1].body, false);
  assert.equal(bodies[2].body.max_completion_tokens, 4096);
  assert.equal('max_tokens' in bodies[2].body, false);
  assert.equal(bodies[3].body.max_tokens, 256);
  assert.equal(bodies[4].body.max_tokens, 4096);

  globalThis.fetch = async () => new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', {
    status: 200, headers: { 'content-type': 'text/event-stream' },
  });
  let streamed;
  await createChatCompletionStream({ ...base, baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', maxTokens: 8192, onPayloadPrepared: (p) => { streamed = p; } });
  assert.equal(streamed.max_tokens, 8192);
});

test('Anthropic uses its protocol default or the configured request budget', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  let body;
  globalThis.fetch = async (_url, options) => {
    body = JSON.parse(options.body);
    return Response.json({ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
  };
  const options = { baseUrl: 'https://api.anthropic.com', apiKey: 'k', model: 'claude-x', messages: [{ role: 'user', content: 'hi' }], maxRetries: 0 };
  await createAnthropicCompletion(options);
  assert.equal(body.max_tokens, 16384);
  await createAnthropicCompletion({ ...options, maxTokens: 8192 });
  assert.equal(body.max_tokens, 8192);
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

test('a complete write retry can execute after a truncated write', async () => {
  const writes = [];
  const runtime = writeRuntime(writes);
  const toolMessages = [];
  const responses = [
    { text: '', finishReason: 'length', toolCalls: [{ id: 'w1', name: 'write', arguments: truncatedRaw, argumentsComplete: false }] },
    { text: '', finishReason: 'tool_calls', toolCalls: [{ id: 'w2', name: 'write', arguments: JSON.stringify({ file_path: '/repo/src/units.js', content: big.slice(0, 19000) }) }] },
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
  assert.equal(writes.length, 1, 'only the complete write runs');
  assert.equal(writes[0].content, big.slice(0, 19000));
  assert.match(toolMessages[0].content, /Truncated tool arguments for write/);
  assert.notEqual(toolMessages[1].error, true);
});

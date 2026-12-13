import test from 'node:test';
import assert from 'node:assert/strict';
import { createChatCompletion as anthropicCompletion } from '../src/core/provider/anthropic.js';
import { liftToolImages } from '../src/core/provider/openai-compatible.js';
import { microCompactMessages } from '../src/core/context-compact.js';
import { modelSupportsVision } from '../src/core/model-vision.js';
import { resolveAuxiliaryModel, resolveModelReasoningEffort } from '../src/core/model-settings.js';
import { resolveOpenAICompatibleReasoning } from '../src/core/provider/reasoning-effort.js';

const image = { mime: 'image/webp', data: 'QUJD' };
const history = [
  { role: 'user', content: 'look' },
  { role: 'assistant', content: '', tool_calls: [
    { id: 'c1', type: 'function', function: { name: 'read', arguments: '{"path":"a.png"}' } },
    { id: 'c2', type: 'function', function: { name: 'read', arguments: '{"path":"b.txt"}' } },
  ] },
  { role: 'tool', tool_call_id: 'c1', content: 'Image attached after the tool results: a.png', model_images: [image] },
  { role: 'tool', tool_call_id: 'c2', content: 'text body' },
  { role: 'assistant', content: 'done' },
];

test('OpenAI-compatible lowering puts tool images in one user message after the whole tool run', () => {
  const lowered = liftToolImages(history);
  assert.deepEqual(lowered.map((message) => message.role), ['user', 'assistant', 'tool', 'tool', 'user', 'assistant']);
  assert.deepEqual(lowered[4].content, [
    { type: 'text', text: '[Images returned by tool calls: c1]' },
    { type: 'image_url', image_url: { url: 'data:image/webp;base64,QUJD' } },
  ]);
  assert.deepEqual(liftToolImages(history), lowered, 'deterministic, so the prefix is cache-stable');
  const noImages = history.map(({ model_images: _images, ...message }) => message);
  assert.deepEqual(liftToolImages(noImages), noImages);
});

test('Anthropic lowering keeps tool images inside tool_result content', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  let body = null;
  globalThis.fetch = async (_url, options = {}) => {
    body = JSON.parse(options.body);
    return new Response(JSON.stringify({ content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  await anthropicCompletion({ baseUrl: 'https://example.invalid/anthropic', apiKey: 'k', model: 'claude-x', messages: history.slice(0, 4), maxTokens: 16 });
  const results = body.messages.at(-1);
  assert.equal(results.role, 'user');
  assert.deepEqual(results.content[0].content, [
    { type: 'text', text: 'Image attached after the tool results: a.png' },
    { type: 'image', source: { type: 'base64', media_type: 'image/webp', data: 'QUJD' } },
  ]);
  assert.equal(results.content[1].content, 'text body');
});

test('pruning an old tool result drops its image too', () => {
  const many = [{ role: 'user', content: 'go' }];
  for (let index = 0; index < 4; index += 1) {
    many.push({ role: 'assistant', content: '', tool_calls: [{ id: `c${index}`, type: 'function', function: { name: 'read', arguments: '{}' } }] });
    many.push({ role: 'tool', tool_call_id: `c${index}`, content: 'x'.repeat(4000), model_images: [image] });
  }
  const { messages, changed } = microCompactMessages(many, { keepRecent: 1 });
  assert.equal(changed, true);
  const tools = messages.filter((message) => message.role === 'tool');
  assert.equal(tools.slice(0, -1).some((message) => message.model_images), false);
  assert.deepEqual(tools.at(-1).model_images, [image]);
});

test('vision capability follows Web (on) unless model.vision is false', () => {
  assert.equal(modelSupportsVision({ model: { name: 'gpt-4.1-mini' } }), true);
  assert.equal(modelSupportsVision({ model: { name: 'deepseek-chat' } }), true);
  assert.equal(modelSupportsVision({ model: { name: 'text-only', vision: false } }), false);
  assert.equal(modelSupportsVision({ model: { name: 'x', vision: 'false' } }), false);
  assert.equal(modelSupportsVision({}), true);
  const config = { model: { vision: true, fast_enabled: true, fast_name: 'lite', fast_vision: false } };
  assert.equal(modelSupportsVision(config), true);
  assert.equal(modelSupportsVision({ ...config, runtime: { use_fast_model: true } }), false);
});

test('the main and Lite profiles independently control reasoning fields on the wire', () => {
  const config = { model: {
    name: 'qwen3.8-main', reasoning_enabled: false, reasoning_send_disabled: false,
    fast_enabled: true, fast_name: 'qwen3.8-lite', fast_reasoning_enabled: false, fast_reasoning_send_disabled: true,
  } };
  const wire = (model, effort) => resolveOpenAICompatibleReasoning({ baseUrl: 'http://localhost/v1', model, effort });
  assert.deepEqual(wire(config.model.name, resolveModelReasoningEffort(config)), {});
  let lite = resolveAuxiliaryModel(config);
  assert.equal(lite.model, 'qwen3.8-lite');
  assert.equal(lite.timeoutMs, 60000);
  assert.deepEqual(wire(lite.model, lite.reasoningEffort), { enable_thinking: false });
  config.model.fast_reasoning_enabled = true;
  config.model.fast_reasoning_auto = false;
  config.model.fast_reasoning_effort = 'medium';
  lite = resolveAuxiliaryModel(config);
  assert.equal(lite.reasoningEffort, 'medium');
  assert.deepEqual(wire(lite.model, lite.reasoningEffort), { enable_thinking: true });
  config.model.fast_enabled = false;
  assert.deepEqual(resolveAuxiliaryModel(config), { model: config.model.name, reasoningEffort: 'auto' });
});

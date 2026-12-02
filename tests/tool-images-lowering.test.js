import test from 'node:test';
import assert from 'node:assert/strict';
import { createChatCompletion as anthropicCompletion } from '../src/core/provider/anthropic.js';
import { liftToolImages } from '../src/core/provider/openai-compatible.js';
import { microCompactMessages } from '../src/core/context-compact.js';
import { modelSupportsVision } from '../src/core/model-vision.js';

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
});

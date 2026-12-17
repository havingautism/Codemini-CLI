import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createChatCompletion,
  createChatCompletionStream,
} from '../src/core/provider/anthropic.js';
import { createToolRuntime } from '../src/core/tool-runtime.js';
import { VERSION } from '../src/core/version.js';
import { runAgentLoop } from '../src/core/agent-loop.js';

test('Anthropic DeepSeek completion explicitly disables thinking when requested', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  let requestBody = null;
  globalThis.fetch = async (_url, options = {}) => {
    assert.equal(new Headers(options.headers).get('user-agent'), `codemini/${VERSION}`);
    requestBody = JSON.parse(options.body);
    return new Response(JSON.stringify({
      content: [{ type: 'text', text: '🧪 Plan 工具注释测试' }],
      usage: { input_tokens: 10, output_tokens: 8 },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  let preparedPayload = null;
  const result = await createChatCompletion({
    baseUrl: 'https://api.deepseek.com/anthropic',
    apiKey: 'test-key',
    model: 'deepseek-v4-flash',
    messages: [{ role: 'user', content: 'title' }],
    reasoningEffort: 'off',
    maxTokens: 256,
    onPayloadPrepared: (payload) => { preparedPayload = payload; },
  });

  assert.deepEqual(preparedPayload, requestBody);
  assert.deepEqual(requestBody.thinking, { type: 'disabled' });
  assert.equal(requestBody.max_tokens, 256);
  assert.equal(result.text, '🧪 Plan 工具注释测试');
});

test('Anthropic DeepSeek adaptation follows prefixed model names across gateways', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  let requestBody = null;
  globalThis.fetch = async (_url, options = {}) => {
    requestBody = JSON.parse(options.body);
    return new Response(JSON.stringify({
      content: [{ type: 'text', text: '💬 Gateway title' }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  await createChatCompletion({
    baseUrl: 'https://example.invalid/anthropic',
    apiKey: 'test-key',
    model: 'deepseek/deepseek-v4-flash',
    messages: [{ role: 'user', content: 'title' }],
    reasoningEffort: 'off',
    maxTokens: 256,
  });

  assert.deepEqual(requestBody.thinking, { type: 'disabled' });
});

test('Anthropic non-stream completion forwards an external abort signal', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const controller = new AbortController();
  controller.abort(new Error('title task disposed'));
  let receivedSignal = null;
  globalThis.fetch = async (_url, options = {}) => {
    receivedSignal = options.signal;
    throw options.signal?.reason || new Error('request was not aborted');
  };

  await assert.rejects(
    createChatCompletion({
      baseUrl: 'https://example.invalid',
      apiKey: 'test-key',
      model: 'test-model',
      messages: [{ role: 'user', content: 'title' }],
      signal: controller.signal,
    }),
    /title task disposed/,
  );
  assert.equal(receivedSignal?.aborted, true);
});

test('Anthropic stream requires content_block_stop before tool arguments are executable', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const streamBody = [
    'event: content_block_start',
    'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"tool-1","name":"write","input":{}}}',
    '',
    'event: content_block_delta',
    'data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"a.txt\\",\\"content\\":\\"complete-looking\\"}"}}',
    '',
    'event: message_delta',
    'data: {"type":"message_delta","delta":{"stop_reason":"tool_use"}}',
    '',
    'event: message_stop',
    'data: {"type":"message_stop"}',
    '',
  ].join('\r\n');
  globalThis.fetch = async () => new Response(streamBody, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });

  const result = await createChatCompletionStream({
    baseUrl: 'https://example.invalid',
    apiKey: 'test-key',
    model: 'test-model',
    messages: [{ role: 'user', content: 'write it' }],
    tools: [{
      type: 'function',
      function: { name: 'write', parameters: { type: 'object' } },
    }],
  });

  assert.equal(result.toolCalls.length, 1);
  assert.equal(result.toolCalls[0].argumentsComplete, false);
  assert.doesNotThrow(() => JSON.parse(result.toolCalls[0].arguments));
});

test('Anthropic stream marks tool arguments complete after block and message completion', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const streamBody = [
    'event: content_block_start',
    'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"tool-1","name":"write","input":{}}}',
    '',
    'event: content_block_delta',
    'data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"a.txt\\",\\"content\\":\\"ok\\"}"}}',
    '',
    'event: content_block_stop',
    'data: {"type":"content_block_stop","index":0}',
    '',
    'event: message_delta',
    'data: {"type":"message_delta","delta":{"stop_reason":"tool_use"}}',
    '',
    'event: message_stop',
    'data: {"type":"message_stop"}',
    '',
  ].join('\n');
  globalThis.fetch = async (_url, options) => {
    assert.equal(new Headers(options.headers).get('user-agent'), `codemini/${VERSION}`);
    return new Response(streamBody, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  };

  const result = await createChatCompletionStream({
    baseUrl: 'https://example.invalid',
    apiKey: 'test-key',
    model: 'test-model',
    messages: [{ role: 'user', content: 'write it' }],
  });

  assert.equal(result.toolCalls[0].argumentsComplete, true);
});

test('Anthropic stream requires positive message completion before tool dispatch', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const fixtures = [
    { name: 'complete message', blockStop: true, reason: 'tool_use', messageStop: true, executable: true },
    // Gateways that close after message_delta without message_stop still completed the message.
    { name: 'EOF before message_stop', blockStop: true, reason: 'tool_use', executable: true },
    { name: 'EOF before both message terminal events', blockStop: true },
    ...['refusal', 'pause_turn', 'end_turn', 'stop_sequence', 'model_context_window_exceeded', 'unknown']
      .map((reason) => ({ name: `EOF after ${reason} does not authorize a tool call`, blockStop: true, reason })),
    { name: 'message_stop without stop reason', blockStop: true, messageStop: true },
    { name: 'message_stop with empty stop reason', blockStop: true, reason: '', messageStop: true },
    { name: 'message_stop before tool block closes', reason: 'tool_use', messageStop: true },
    { name: 'max_tokens with complete JSON', blockStop: true, reason: 'max_tokens', messageStop: true },
    { name: 'length with complete JSON', blockStop: true, reason: 'length', messageStop: true },
    { name: 'gateway DONE without message_stop', blockStop: true, reason: 'tool_use', done: true, executable: true },
  ];
  for (const fixture of fixtures) {
    await t.test(fixture.name, async () => {
      const events = [
        { type: 'message_start', message: { usage: { input_tokens: 10 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tool-1', name: 'counter', input: {} } },
        { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"value":"ok"}' } },
      ];
      if (fixture.blockStop) events.push({ type: 'content_block_stop', index: 0 });
      if (fixture.reason !== undefined) events.push({ type: 'message_delta', delta: { stop_reason: fixture.reason }, usage: { output_tokens: 5 } });
      if (fixture.messageStop) events.push({ type: 'message_stop' });
      const streamBody = events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('')
        + (fixture.done ? 'data: [DONE]\n\n' : '');
      globalThis.fetch = async () => new Response(streamBody, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
      let effects = 0;
      const runtime = createToolRuntime({
        definitions: [{ type: 'function', function: { name: 'counter', parameters: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'] } } }],
        handlers: { counter: async () => { effects += 1; } },
      });
      const result = await createChatCompletionStream({
        baseUrl: 'https://example.invalid', apiKey: 'test-key', model: 'test-model',
        messages: [{ role: 'user', content: 'count once' }], tools: runtime.definitions(),
      });
      assert.equal(result.toolCalls.length, 1);
      assert.equal(result.toolCalls[0].argumentsComplete, fixture.executable === true);
      assert.deepEqual(JSON.parse(result.toolCalls[0].arguments), { value: 'ok' });
      assert.equal(result.usage.input_tokens, 10);
      const response = runtime.beginModelResponse(result.toolCalls);
      let requests = 0;
      const loopResult = await runAgentLoop({
        systemPrompt: 'test', userPrompt: 'count once', model: 'test-model',
        toolRuntime: runtime, approvalMode: 'full_access', skipAnalysisNudge: true,
        config: { memory: { enabled: false } },
        requestCompletion: async () => ++requests === 1 ? result : { text: 'done', toolCalls: [] },
      });
      assert.equal(loopResult.text, 'done');
      assert.equal(effects, fixture.executable ? 1 : 0);
      if (!fixture.executable) {
        assert.equal(response.calls[0].args._invalid_json, true);
        assert.equal(response.calls[0].args._truncated, true);
      }
    });
  }
});

test('Anthropic tool results preserve explicit error status', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  let requestBody = null;
  globalThis.fetch = async (_url, options = {}) => {
    requestBody = JSON.parse(options.body);
    return new Response(JSON.stringify({
      content: [{ type: 'text', text: 'retrying safely' }],
      stop_reason: 'end_turn',
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  await createChatCompletion({
    baseUrl: 'https://example.invalid',
    apiKey: 'test-key',
    model: 'test-model',
    messages: [
      {
        role: 'assistant',
        content: '',
        tool_calls: [{
          id: 'tool-1',
          type: 'function',
          function: { name: 'write', arguments: '{}' },
        }],
      },
      {
        role: 'tool',
        tool_call_id: 'tool-1',
        content: '{"error":"Truncated tool arguments for write"}',
        tool_status: 'error',
      },
    ],
  });

  const resultBlock = requestBody.messages[1].content[0];
  assert.equal(resultBlock.type, 'tool_result');
  assert.equal(resultBlock.is_error, true);
});

test('Anthropic tool continuation replays signed empty thinking and original block order', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const content = [
    { type: 'text', text: 'Before.' },
    { type: 'thinking', thinking: '', signature: 'opaque-signature' },
    { type: 'text', text: 'After.' },
    { type: 'tool_use', id: 'id-1', name: 'read', input: { path: 'demo.js' } },
  ];
  const events = content.flatMap((block, index) => [
    { type: 'content_block_start', index, content_block: block },
    { type: 'content_block_stop', index },
  ]);
  events.push({ type: 'message_delta', delta: { stop_reason: 'tool_use' } }, { type: 'message_stop' });
  const stream = events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
  const requests = [];
  globalThis.fetch = async (_url, options) => {
    requests.push(JSON.parse(options.body));
    if (requests.length === 1) return new Response(stream);
    return Response.json({ content: [{ type: 'text', text: 'Done.' }] });
  };
  const request = {
    baseUrl: 'https://api.anthropic.com', apiKey: 'test', model: 'claude-sonnet-5',
    messages: [{ role: 'user', content: 'Inspect demo.js' }],
    tools: [{ type: 'function', function: { name: 'read', parameters: { type: 'object' } } }],
  };
  const first = await createChatCompletionStream(request);
  await createChatCompletion({
    ...request,
    messages: [...request.messages, first.assistantMessage,
      { role: 'tool', tool_call_id: 'id-1', content: 'source' }],
  });
  assert.deepEqual(requests[1].messages[1].content, content);
  assert.deepEqual(requests[0].cache_control, { type: 'ephemeral' });
  assert.deepEqual(requests[1].cache_control, { type: 'ephemeral' });
});

test('Anthropic skips assistant messages whose tool call was dropped by compaction', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  let request;
  globalThis.fetch = async (_url, options) => {
    request = JSON.parse(options.body);
    return Response.json({ content: [{ type: 'text', text: 'Done.' }] });
  };
  await createChatCompletion({
    baseUrl: 'https://example.invalid', apiKey: 'test', model: 'test-model',
    messages: [
      { role: 'user', content: 'Start.' },
      { role: 'assistant', content: '', anthropic_content: [{ type: 'tool_use', id: 'removed' }] },
      { role: 'assistant', content: 'Kept.', anthropic_content: [
        { type: 'tool_use', id: 'also-removed' }, { type: 'text', text: 'Kept.' },
      ] },
      { role: 'user', content: 'Continue.' },
    ],
  });
  assert.deepEqual(request.messages.filter((message) => message.role === 'assistant'), [
    { role: 'assistant', content: [{ type: 'text', text: 'Kept.' }] },
  ]);
});

test('Claude retries a rejected thinking binding without rewriting conversation blocks', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const requests = [];
  globalThis.fetch = async (_url, options) => {
    requests.push({ headers: options.headers, body: JSON.parse(options.body) });
    if (requests.length === 1) {
      return Response.json({ error: { message: 'The block is bound to a different conversation' } }, { status: 400 });
    }
    return Response.json({ content: [{ type: 'text', text: 'Recovered.' }] });
  };
  const result = await createChatCompletion({
    baseUrl: 'https://api.anthropic.com', apiKey: 'test', model: 'claude-sonnet-5.5',
    messages: [
      { role: 'assistant', content: 'Earlier.', reasoning_details: [{ type: 'thinking', thinking: '', signature: 'opaque' }] },
      { role: 'user', content: 'Continue.' },
    ],
  });
  assert.equal(result.text, 'Recovered.');
  assert.deepEqual(requests[1].body.messages, requests[0].body.messages);
  assert.deepEqual(requests.map(({ headers }) => new Headers(headers).get('user-agent')),
    [`codemini/${VERSION}`, `codemini/${VERSION}`]);
  assert.equal(requests[0].headers['anthropic-beta'], undefined);
  assert.equal(requests[1].headers['anthropic-beta'], 'thinking-binding-controls-2026-08-01');
  assert.equal(requests[1].body.thinking.block_binding.prefix_mismatch_behavior, 'drop_block');
});

test('Goal stream accepts tool calls without message_stop only with tool_use and whole JSON', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const cases = [
    { name: 'tool_use without message_stop', reason: 'tool_use', blockStop: true, json: '{"value":"ok"}', interrupted: false },
    { name: 'unclosed tool block', reason: 'tool_use', blockStop: false, json: '{"value":"ok"}', interrupted: true },
    { name: 'incomplete JSON', reason: 'tool_use', blockStop: true, json: '{"value":', interrupted: true },
    { name: 'EOF without stop_reason', blockStop: true, json: '{"value":"ok"}', interrupted: true },
    { name: 'EOF with non-tool stop reason', reason: 'pause_turn', blockStop: true, json: '{"value":"ok"}', interrupted: true },
    { name: 'max_tokens', reason: 'max_tokens', blockStop: true, json: '{"value":"ok"}', messageStop: true, interrupted: true },
  ];
  for (const c of cases) {
    await t.test(c.name, async () => {
      const events = [
        { type: 'message_start', message: { usage: { input_tokens: 10 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tool-1', name: 'counter', input: {} } },
        { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: c.json } },
      ];
      if (c.blockStop) events.push({ type: 'content_block_stop', index: 0 });
      if (c.reason) events.push({ type: 'message_delta', delta: { stop_reason: c.reason } });
      if (c.messageStop) events.push({ type: 'message_stop' });
      const body = events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
      globalThis.fetch = async () => new Response(body, { headers: { 'content-type': 'text/event-stream' } });
      const call = () => createChatCompletionStream({
        baseUrl: 'https://example.invalid', apiKey: 'test-key', model: 'test-model',
        messages: [{ role: 'user', content: 'go' }], detectInterruptedStream: true,
      });
      if (c.interrupted) await assert.rejects(call, (e) => e.code === 'GOAL_MODEL_STREAM_INTERRUPTED');
      else assert.equal((await call()).toolCalls[0].argumentsComplete, true);
    });
  }
});


test('Goal stream still accepts a text-only end_turn without message_stop', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const events = [
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'Finished.' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
  ];
  const body = events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
  globalThis.fetch = async () => new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  const result = await createChatCompletionStream({
    baseUrl: 'https://example.invalid', apiKey: 'test-key', model: 'test-model',
    messages: [{ role: 'user', content: 'go' }], detectInterruptedStream: true,
  });
  assert.equal(result.text, 'Finished.');
  assert.deepEqual(result.toolCalls, []);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { sanitizeGatewayMessages, liftToolImages } from '../src/core/provider/openai-compatible.js';
import { createChatCompletion as anthropicCompletion } from '../src/core/provider/anthropic.js';
import { loadConfig, saveConfig } from '../src/core/config-store.js';
import { createSession, loadSession } from '../src/core/session-store.js';
import { createRuntimeRunner } from '../src/core/feishu/runner.js';
import { normalizeFeishuConfig } from '../src/core/feishu/config.js';
import { closeSqliteDatabasesForTests } from '../src/core/sqlite-database.js';

const image = { mime: 'image/webp', data: 'QUJD' };

test('OpenAI-compatible wire messages keep only protocol fields', () => {
  const wire = sanitizeGatewayMessages([
    {
      role: 'system',
      content: 'sys',
      compaction: { kind: 'summary' },
      model_context: true,
    },
    {
      role: 'user',
      content: 'look',
      model_context: true,
      model_context_source: 'runtime',
      model_context_reason: 'completion-check-nudge',
      at: '2026-01-01T00:00:00.000Z',
    },
    {
      role: 'assistant',
      content: '',
      at: '2026-01-01T00:00:01.000Z',
      usage: { prompt_tokens: 10 },
      file_changes: [{ path: 'a.txt', action: 'edit' }],
      sdk_provider: 'openai-compatible',
      model: 'qa-local',
      reasoning_content: 'thinking',
      reasoning_details: [{ type: 'reasoning.text', text: 'thinking' }],
      tool_calls: [{
        id: 'c1',
        type: 'function',
        function: { name: 'read', arguments: '{"path":"a.png"}', extra: true },
        durationMs: 12,
        summary: 'content from a.png',
        status: 'done',
        resultMeta: { bytes: 1 },
        fileChange: { path: 'a.png', action: 'edit' },
        fileChanges: [{ path: 'a.png', action: 'edit' }],
      }],
    },
    {
      role: 'tool',
      tool_call_id: 'c1',
      content: 'Image attached after the tool results: a.png',
      model_images: [image],
      tool_duration_ms: 12,
      tool_summary: 'image',
      tool_status: 'done',
      tool_result_meta: { bytes: 1 },
      tool_file_change: { path: 'a.png' },
      name: 'read',
    },
  ]);
  assert.deepEqual(wire[0], { role: 'system', content: 'sys' });
  assert.deepEqual(wire[1], { role: 'user', content: 'look' });
  assert.deepEqual(wire[2], {
    role: 'assistant',
    content: '',
    reasoning_content: 'thinking',
    reasoning_details: [{ type: 'reasoning.text', text: 'thinking' }],
    tool_calls: [{
      id: 'c1',
      type: 'function',
      function: { name: 'read', arguments: '{"path":"a.png"}' },
    }],
  });
  assert.deepEqual(wire[3], {
    role: 'tool',
    content: 'Image attached after the tool results: a.png',
    tool_call_id: 'c1',
  });
  assert.equal(wire[4].role, 'user');
  assert.equal(wire[4].content[1].type, 'image_url');
  assert.deepEqual(Object.keys(wire[2].tool_calls[0]).sort(), ['function', 'id', 'type']);
  // Idempotent: running again must not change bytes (cache-stable).
  assert.equal(JSON.stringify(sanitizeGatewayMessages(wire)), JSON.stringify(wire.slice(0, 4).concat(wire[4])));
  assert.equal(typeof liftToolImages, 'function');
});

test('Anthropic wire tool_use blocks omit UI metadata on tool_calls', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  let body = null;
  globalThis.fetch = async (_url, options = {}) => {
    body = JSON.parse(options.body);
    return new Response(JSON.stringify({
      content: [{ type: 'text', text: 'ok' }],
      usage: { input_tokens: 1, output_tokens: 1 },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  await anthropicCompletion({
    baseUrl: 'https://example.invalid/anthropic',
    apiKey: 'k',
    model: 'claude-x',
    maxTokens: 16,
    messages: [
      { role: 'user', content: 'look', model_context_source: 'runtime', model_context_reason: 'nudge' },
      {
        role: 'assistant',
        content: '',
        file_changes: [{ path: 'a.txt', action: 'edit' }],
        usage: { prompt_tokens: 3 },
        tool_calls: [{
          id: 'c1',
          type: 'function',
          function: { name: 'read', arguments: '{"path":"a.png"}' },
          durationMs: 9,
          summary: 'image',
          status: 'done',
        }],
      },
      { role: 'tool', tool_call_id: 'c1', content: 'ok', tool_duration_ms: 9, tool_summary: 'ok', tool_status: 'done' },
    ],
  });
  const dumped = JSON.stringify(body);
  assert.doesNotMatch(dumped, /durationMs|tool_duration_ms|tool_summary|file_changes|model_context_source|model_context_reason|"usage"/);
  const assistant = body.messages.find((message) => message.role === 'assistant');
  const toolUse = assistant.content.find((block) => block.type === 'tool_use');
  assert.deepEqual(Object.keys(toolUse).sort(), ['id', 'input', 'name', 'type']);
  const user = body.messages.find((message) => message.role === 'user' && !Array.isArray(message.content));
  // The first user text is a content-block list or a string; either way no UI keys.
  assert.equal(body.messages[0].role, 'user');
  assert.deepEqual(Object.keys(body.messages[0]).sort(), ['content', 'role']);
});

test('turn-2 prefix is byte-identical to the last turn-1 request, including tool_calls', { timeout: 30_000 }, async (t) => {
  closeSqliteDatabasesForTests();
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wire-prefix-'));
  process.env.CODEMINI_GLOBAL_DIR = dir;
  t.after(async () => {
    closeSqliteDatabasesForTests();
    if (previous === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8 });
  });
  const project = path.join(dir, 'project');
  await fs.mkdir(project);
  await fs.writeFile(path.join(project, 'notes.txt'), 'hello-from-prefix-test\n');

  const requests = [];
  const sse = (delta, finish = null) =>
    `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  const textOf = (content) => typeof content === 'string'
    ? content
    : (Array.isArray(content) ? content.filter((part) => part?.type === 'text').map((part) => part.text).join('\n') : '');
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    if (body.stream === true && Array.isArray(body.tools) && body.tools.length) requests.push(body);
    if (body.stream !== true) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Title' }, finish_reason: 'stop' }] }));
      return;
    }
    const last = body.messages.at(-1);
    const wantsRead = last?.role === 'user' && /READ/.test(textOf(last.content));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(wantsRead
      ? `${sse({ tool_calls: [{ index: 0, id: 'call_read', type: 'function', function: { name: 'read', arguments: JSON.stringify({ path: 'notes.txt' }) } }] })}${sse({}, 'tool_calls')}data: [DONE]\n\n`
      : `${sse({ content: 'OK' })}${sse({}, 'stop')}data: [DONE]\n\n`);
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  await saveConfig({
    gateway: { base_url: `http://127.0.0.1:${server.address().port}/v1`, api_key: 'local-test', max_retries: 0, timeout_ms: 20000 },
    sdk: { provider: 'openai-compatible' },
    model: { name: 'qa-local', reasoning_enabled: false },
    context: { project_context_enabled: false, project_instructions_enabled: false, microcompact_enabled: false },
    execution: { mode: 'code', approval_mode: 'review' },
    sandbox: { enabled: false },
    memory: { enabled: false, background_review: { enabled: false } },
    ui: { language: 'en', reply_language: 'en' },
  });
  const runner = createRuntimeRunner({
    baseConfig: await loadConfig(),
    feishu: normalizeFeishuConfig({ approval_mode: 'review', mode: 'code', progress: false }, { projectDir: project }),
  });
  t.after(() => runner.close());
  const session = await createSession(project);
  await runner.run({
    session,
    text: 'READ notes.txt',
    sessionAllowStore: [],
    requestToolApproval: async () => ({ approved: true, reply: 'once' }),
  });
  const afterTurn1 = await loadSession(session.id);
  const stored = afterTurn1.messages.find((message) => message.role === 'assistant' && message.tool_calls)?.tool_calls?.[0];
  assert.equal(stored.durationMs > 0, true, 'UI duration stays in session storage');
  assert.equal(stored.status, 'done');
  assert.match(stored.summary, /notes\.txt/);

  const turn1Count = requests.length;
  await runner.release(session.id);
  await runner.run({
    session: await loadSession(session.id),
    text: 'thanks',
    sessionAllowStore: [],
    requestToolApproval: async () => ({ approved: true, reply: 'once' }),
  });

  const turn1FollowUp = requests[turn1Count - 1];
  const turn2 = requests[turn1Count];
  assert.ok(turn1FollowUp && turn2, `expected follow-up + turn 2, got ${requests.length} (split at ${turn1Count})`);
  const prefix = turn2.messages.slice(0, turn1FollowUp.messages.length);
  const leaked = [];
  for (const message of [...turn1FollowUp.messages, ...turn2.messages]) {
    for (const key of Object.keys(message)) {
      if (!['role', 'content', 'tool_calls', 'tool_call_id', 'reasoning_content', 'reasoning_details'].includes(key)) {
        leaked.push(`${message.role}.${key}`);
      }
    }
    for (const call of message.tool_calls || []) {
      if (JSON.stringify(Object.keys(call).sort()) !== JSON.stringify(['function', 'id', 'type'])) {
        leaked.push(`tool_calls keys ${Object.keys(call)}`);
      }
    }
  }
  assert.deepEqual(leaked, []);
  assert.deepEqual(prefix, turn1FollowUp.messages);
  assert.equal(JSON.stringify(prefix), JSON.stringify(turn1FollowUp.messages));
});

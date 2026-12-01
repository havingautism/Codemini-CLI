import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { closeSqliteDatabasesForTests } from '../src/core/sqlite-database.js';
import { loadConfig, saveConfig } from '../src/core/config-store.js';
import { createSession, loadSession } from '../src/core/session-store.js';
import { loadSavedPermissions } from '../src/core/permission/saved.js';
import { createRuntimeRunner } from '../src/core/feishu/runner.js';
import { normalizeFeishuConfig } from '../src/core/feishu/config.js';
import { resolveShellContext } from '../src/core/shell-profile.js';

const shellTool = resolveShellContext().commandToolName;

const sse = (delta, finish = null) => `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;

function mockGateway() {
  let callId = 0;
  return async (_url, init) => {
    const body = JSON.parse(init.body);
    const last = body.messages.at(-1);
    const lastText = typeof last?.content === 'string' ? last.content : JSON.stringify(last?.content || '');
    const wantsTool = Array.isArray(body.tools) && body.tools.length && last?.role === 'user' && /first|other chat|again/.test(lastText);
    const stream = wantsTool
      ? sse({ tool_calls: [{ index: 0, id: `call-${++callId}`, type: 'function', function: { name: shellTool, arguments: JSON.stringify({ command: 'node -e "console.log(1)"' }) } }] }) + sse({}, 'tool_calls')
      : sse({ content: 'done' }) + sse({}, 'stop');
    if (body.stream === false) return Response.json({ choices: [{ message: { content: 'done' } }] });
    return new Response(`${stream}data: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  };
}

test('Feishu runtimes keep "always allow" per session and never write it to the project', async (t) => {
  closeSqliteDatabasesForTests();
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'feishu-scope-'));
  process.env.CODEMINI_GLOBAL_DIR = dir;
  const originalFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = originalFetch;
    closeSqliteDatabasesForTests();
    if (previous === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8 });
  });
  const project = path.join(dir, 'project');
  await fs.mkdir(project);
  const config = {
    sdk: { provider: 'openai-compatible' },
    gateway: { base_url: 'http://127.0.0.1:9/v1', api_key: 'test-key', timeout_ms: 5000, max_retries: 0 },
    model: { name: 'test-model', reasoning_enabled: false, reasoning_effort: 'off' },
    context: { project_context_enabled: false, project_instructions_enabled: false, microcompact_enabled: false },
    execution: { mode: 'code', approval_mode: 'review' },
    sandbox: { enabled: false },
    tools: { max_parallel_calls: 1 },
    memory: { enabled: false, background_review: { enabled: false } },
    ui: { language: 'en', reply_language: 'en' },
    soul: { preset: 'default' },
  };
  await saveConfig(config);
  globalThis.fetch = mockGateway();
  const runner = createRuntimeRunner({ baseConfig: await loadConfig(), feishu: normalizeFeishuConfig({ approval_mode: 'review' }, { projectDir: project }) });

  const asked = [];
  const ask = (label, reply) => async (request) => {
    asked.push(`${label}:${request.name}`);
    return reply === 'always' ? { approved: true, always: true, reply: 'always' } : { approved: true, reply: 'once' };
  };
  const storeA = [];
  const storeB = [];
  const sessionA = await createSession(project);
  const sessionB = await createSession(project);

  await runner.run({ session: sessionA, text: 'first', sessionAllowStore: storeA, requestToolApproval: ask('A1', 'always') });
  assert.deepEqual(asked, [`A1:${shellTool}`]);
  assert.ok(storeA.length > 0, 'always rule kept in the Feishu session store');

  // Another Feishu session on the same project still asks.
  await runner.run({ session: sessionB, text: 'other chat', sessionAllowStore: storeB, requestToolApproval: ask('B1', 'once') });
  assert.deepEqual(asked, [`A1:${shellTool}`, `B1:${shellTool}`]);
  assert.equal(storeB.length, 0);

  // The first session, on a fresh runtime, remembers its grant.
  await runner.release(sessionA.id);
  const reloadedA = await loadSession(sessionA.id);
  await runner.run({ session: reloadedA, text: 'again', sessionAllowStore: storeA, requestToolApproval: ask('A2', 'once') });
  assert.deepEqual(asked, [`A1:${shellTool}`, `B1:${shellTool}`], 'no second prompt for session A');

  assert.deepEqual(await loadSavedPermissions(project), [], 'nothing persisted for the project');
  await runner.close();
});

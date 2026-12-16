import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createChatRuntime } from '../src/core/chat-runtime.js';
import { saveConfig } from '../src/core/config-store.js';
import { createSession, loadSession } from '../src/core/session-store.js';
import { closeSqliteDatabasesForTests } from '../src/core/sqlite-database.js';

test('Chat Auto Review uses original intent, not expanded file bodies', { timeout: 15_000 }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-review-request-'));
  const previousDir = process.env.CODEMINI_GLOBAL_DIR;
  const originalFetch = globalThis.fetch;
  process.env.CODEMINI_GLOBAL_DIR = path.join(dir, 'data');
  let runtime;
  t.after(async () => {
    await runtime?.dispose();
    globalThis.fetch = originalFetch;
    closeSqliteDatabasesForTests();
    if (previousDir === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previousDir;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8 });
  });
  const fileBody = 'REFERENCE_BODY\n'.repeat(1_000);
  await fs.writeFile(path.join(dir, 'reference.txt'), fileBody);
  const config = {
    sdk: { provider: 'openai-compatible' },
    gateway: { base_url: 'http://127.0.0.1:9/v1', api_key: 'test-key', timeout_ms: 3_000, max_retries: 0 },
    model: { name: 'test-model', reasoning_enabled: false },
    context: { project_context_enabled: false, project_instructions_enabled: false },
    execution: { mode: 'normal', approval_mode: 'auto' },
    policy: { safe_mode: true, command_allowlist: [] },
    sandbox: { enabled: false, network: 'allow-all' },
    memory: { enabled: false },
  };
  await saveConfig(config);

  const workRequests = [];
  const reviewRequests = [];
  let proposeTool = false;
  let toolCallCount = 0;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    const reply = (content) => Response.json({ choices: [{ message: { content } }] });
    if (!body.stream) {
      if (body.messages[0].content.startsWith('You evaluate tool operations')) {
        const content = body.messages.at(-1).content;
        reviewRequests.push(JSON.parse(content.slice(content.indexOf('{'))).userRequest);
        return reply(JSON.stringify({ risk: 'low', recommendation: 'deny', description: 'Fixture denial.' }));
      }
      return reply('Fixture title');
    }
    workRequests.push(body);
    const shellTool = body.tools?.find((tool) => /^(bash|powershell|run)$/i.test(tool.function?.name || ''));
    const delta = proposeTool
      ? { tool_calls: [{ index: 0, id: `review-${++toolCallCount}`, type: 'function', function: {
          name: shellTool.function.name,
          arguments: JSON.stringify({ command: 'codemini-review-fixture' }),
        } }] }
      : { content: 'Done.' };
    proposeTool = false;
    const sse = (payload) => `data: ${JSON.stringify({ id: 'review-request-test', ...payload })}\n\n`;
    return new Response(
      sse({ choices: [{ index: 0, delta, finish_reason: null }] })
        + sse({ choices: [{ index: 0, delta: {}, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] })
        + 'data: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } }
    );
  };

  const session = await createSession(dir);
  let humanRequests = 0;
  const runtimeOptions = {
    config, model: 'test-model', systemPrompt: 'Fixture.', workspaceRoot: dir,
    requestToolApproval: async () => { humanRequests++; return { approved: false }; },
  };
  runtime = await createChatRuntime({ ...runtimeOptions, session });
  const input = '总结 @reference.txt\npassword=private-fixture\n只读，不要修改';
  const redacted = input.replace('private-fixture', '[REDACTED]');
  proposeTool = true;
  await runtime.submitMessage({ text: input });
  assert.deepEqual(reviewRequests, [redacted]);
  assert.ok(workRequests[0].messages.some(({ role, content }) =>
    role === 'user' && content.includes(fileBody)));
  await runtime.dispose();
  const saved = await loadSession(session.id);
  assert.equal(saved.messages.find((message) => message.role === 'user').content, input);

  runtime = await createChatRuntime({ ...runtimeOptions, session: saved });
  proposeTool = true;
  await runtime.retryMessage({ userTurnIndex: 0 });
  assert.deepEqual(reviewRequests, [redacted, redacted]);

  const events = [];
  proposeTool = true;
  await runtime.submitMessage({ text: 'x'.repeat(12_001) + '，只读，不要修改' }, (event) => events.push(event));
  assert.deepEqual(reviewRequests, [redacted, redacted]);
  assert.equal(humanRequests, 1);
  assert.ok(events.some((event) =>
    event.type === 'access:review' && event.evaluation?.failureReason === 'request_too_large'));

  proposeTool = true;
  const result = await runtime.submitMessage({
    goalState: { objective: '检查 @reference.txt', criteria: '汇报文件长度', constraints: '禁止修改文件' },
  });
  assert.equal(result.goalState.status, 'paused');
  const goalRequest = 'Objective: 检查 @reference.txt\n\nAcceptance criteria: 汇报文件长度\n\nConstraints: 禁止修改文件';
  assert.equal(reviewRequests.at(-1), goalRequest);

  proposeTool = true;
  const resumed = await runtime.submitMessage({ resumeGoalId: result.goalState.id });
  assert.equal(resumed.goalState.status, 'paused', 'unusable verdict still needs acceptance');
  assert.equal(resumed.goalState.iteration, result.goalState.iteration);
  assert.equal(reviewRequests.at(-1), goalRequest);
  assert.equal(reviewRequests.length, 3, 'retrying acceptance does not review or execute the command again');
});

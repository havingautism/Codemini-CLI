import test from 'node:test';
import { delegationStopFields } from '../src/core/delegation-outcome.js';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createChatRuntime, runForkTask, runSubAgentTask, subAgentRunFailed } from '../src/core/chat-runtime.js';
import { createSession } from '../src/core/session-store.js';
import { closeSqliteDatabasesForTests } from '../src/core/sqlite-database.js';

test('a repeated-call stop propagates to the parent', () => {
  const fields = delegationStopFields({ doomLoop: { reason: 'repeated' } });
  assert.equal(fields.stopReason, 'doom_loop');
  assert.equal(subAgentRunFailed({ ...fields, text: 'Stopped: repeated call' }), true);
});

function response(deltas, finish_reason) {
  const frames = [...deltas.map(delta => ({delta})), {delta: {}, finish_reason}]
    .map(choice => `data: ${JSON.stringify({choices: [{index: 0, ...choice}]})}\n\n`);
  return new Response(frames.join('') + 'data: [DONE]\n\n',
    {headers: {'content-type':'text/event-stream'}});
}

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-delegation-outcome-'));
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  const fetchBefore = globalThis.fetch;
  process.env.CODEMINI_GLOBAL_DIR = dir;
  t.after(async () => {
    globalThis.fetch = fetchBefore;
    closeSqliteDatabasesForTests();
    if (previous === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous;
    await fs.rm(dir, {recursive: true, force: true, maxRetries: 8});
  });
  const config = {
    sdk: {provider: 'openai-compatible'},
    gateway: {base_url: 'http://127.0.0.1:9/v1', api_key: 'fixture', max_retries: 0, timeout_ms: 5000},
    model: {name: 'fixture', reasoning_enabled: false},
    context: {project_context_enabled: false, project_instructions_enabled: false},
    execution: {mode: 'code', approval_mode: 'full_access', max_steps: 2},
    memory: {enabled: false},
    sandbox: {enabled: false},
  };
  return {dir, config, session: await createSession(dir)};
}

function tool(name, args, id) {
  return {tool_calls: [{index: 0, id, type: 'function', function: {name, arguments: JSON.stringify(args)}}]};
}

test('real fork dispatch reports its step limit as incomplete, not successful', async t => {
  const {dir, config, session} = await fixture(t);
  await fs.writeFile(path.join(dir, 'sample.txt'), 'fixture');
  let request = 0;
  globalThis.fetch = async (_url, init) => {
    if (!JSON.parse(init.body).stream) {
      return Response.json({choices: [{message: {content: 'Fixture'}}]});
    }
    request++;
    if (request === 1) return response([tool('fork_task', {
      prompt: 'Inspect the fixture', tasks: [{content: 'Read fixture', status: 'pending'}],
    }, 'fork-test')], 'tool_calls');
    if (request <= 3) return response([tool('read', {path: 'sample.txt'}, `read-${request}`)], 'tool_calls');
    return response([{content: 'Parent continued.'}], 'stop');
  };
  const events = [];
  const runtime = await createChatRuntime({config, session, workspaceRoot: dir, systemPrompt: 'Fixture.'});
  try {
    await runtime.submit('Review the current fixture.', e => events.push(e));
  } finally {
    await runtime.dispose();
  }
  const outcome = events.find(e => e.type === 'plan:step_done' && e.toolCallId === 'fork-test');
  assert.equal(outcome?.status, 'incomplete', JSON.stringify(events.filter(e => String(e.type).includes('plan'))));
  assert.equal(outcome.stopReason, 'max_steps');
  assert.match(outcome.output, /Step limit/);
  for (const type of ['tool:end', 'tool:result']) {
    assert.deepEqual(events.find(e => e.type === type && e.id === 'fork-test')?.resultMeta,
      {status: 'incomplete', stopReason: 'max_steps'});
  }
  assert.equal(session.messages.find(m => m.tool_call_id === 'fork-test')?.tool_status, 'incomplete');
});

test('real subagent preserves completed messages before a terminal model timeout', async t => {
  const {dir, config, session} = await fixture(t);
  await fs.writeFile(path.join(dir, 'sample.txt'), 'fixture');
  let request = 0;
  globalThis.fetch = async (_url, init) => {
    if (++request === 1) return response([tool('read', {path: 'sample.txt'}, 'read-ok')], 'tool_calls');
    return new Promise((_resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Fixture did not receive abort')), 1000);
      init.signal.addEventListener('abort', () => { clearTimeout(timer); reject(init.signal.reason); }, {once: true});
    });
  };
  config.gateway.timeout_ms = 100;
  const output = await runSubAgentTask({
    role: 'researcher', task: 'Read a fixture', parentSession: session, config, model: 'fixture', systemPrompt: 'Fixture.',
    tools: ['read'], workspaceRoot: dir,
  });
  assert.equal(output.stopReason, 'timeout');
  assert.equal(subAgentRunFailed(output), true);
  assert.ok(output.messages.some(m => m.tool_call_id === 'read-ok' && m.tool_status === 'done'));
});

test('fork without a checkpoint still reports normal completion', async t => {
  const {dir, config} = await fixture(t);
  globalThis.fetch = async () => response([{content: 'Normal result.'}], 'stop');
  const output = await runForkTask({
    task: 'Read a fixture', forkPointMessages: [{role: 'system', content: 'Fixture.'}, {role: 'user', content: 'Parent.'}],
    toolDefinitions: [], config, model: 'fixture', systemPrompt: 'Fixture.', workspaceRoot: dir,
  });
  assert.equal(output.stopReason, undefined);
  assert.equal(subAgentRunFailed(output), false);
});

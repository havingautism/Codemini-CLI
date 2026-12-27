import assert from 'node:assert/strict';
import { createServer } from "node:http";
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createChatRuntime, generateSessionTitle, resolveSubAgentModel, runSubAgentTask } from '../src/core/chat-runtime.js';
import { evaluateCommandWithLLM } from '../src/core/command-evaluator.js';
import { loadConfig, saveConfig, setConfigValue } from '../src/core/config-store.js';
import { getModelProfileSettings, resolveProfileConfig, validateModelProfileSettings } from '../src/core/model-profiles.js';
import { resolveAuxiliaryModel, resolveModelReasoningEffort, resolveModelTimeoutMs } from '../src/core/model-settings.js';
import { modelSupportsVision } from '../src/core/model-vision.js';
import { createSession } from '../src/core/session-store.js';
import { closeSqliteDatabasesForTests } from '../src/core/sqlite-database.js';

const model = 'Qwen3.8-27B-LB';

function fixture() {
  return {
    sdk: { provider: 'openai-compatible' },
    gateway: { base_url: 'http://127.0.0.1:9/v1', api_key: 'fixture-key', timeout_ms: 15000, max_retries: 0 },
    model: {
      name: 'legacy-main', fast_name: 'legacy-lite', fast_enabled: true,
      fast_reasoning_enabled: false, fast_reasoning_send_disabled: false,
    },
    model_profiles: {
      enabled: true,
      profiles: [
        { id: 'code', name: 'Code', model, reasoning: 'auto', vision: true, max_context_tokens: 64000, timeout_ms: 39000 },
        { id: 'think', name: 'Think', model, reasoning: 'medium', vision: false, max_output_tokens: 512, timeout_ms: 80500 },
        { id: 'quick', name: 'Quick', model: 'Qwen3.8-fast', reasoning: 'off', timeout_ms: 23000 },
        { id: 'label', name: 'Title', model, reasoning: 'auto', max_output_tokens: 160 },
      ],
      assignments: { main: 'code', subagent: 'think', background: 'quick', review: 'think', title: 'label', compact: '' },
    },
    execution: { mode: 'code', approval_mode: 'review' },
    context: { project_instructions_enabled: false, project_context_enabled: false },
    memory: { enabled: false, background_review: { enabled: false } },
  };
}

async function isolated(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-profiles-'));
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  const original = globalThis.fetch;
  process.env.CODEMINI_GLOBAL_DIR = dir;
  t.after(async () => {
    globalThis.fetch = original;
    closeSqliteDatabasesForTests();
    if (previous === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  await saveConfig(fixture());
  return { dir, config: await loadConfig() };
}

function stream(delta, finish_reason = 'stop') {
  const chunk = { choices: [{ delta, finish_reason }] };
  return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
    headers: { 'content-type': 'text/event-stream' },
  });
}

function completion(content) {
  return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] });
}

test('opening legacy settings only seeds a credential-free draft, with Lite review independent of title changes', () => {
  const config = fixture();
  delete config.model_profiles;
  const before = structuredClone(config);
  const draft = getModelProfileSettings(config);
  assert.equal(draft.enabled, false);
  assert.deepEqual(draft.assignments, { main: 'main', subagent: '', background: 'lite', review: 'lite', title: '', compact: '' });
  assert.equal(draft.profiles[1].reasoning, 'off');
  assert.equal(draft.profiles[1].reasoning_send_disabled, false);
  assert.ok(!JSON.stringify(draft).includes('fixture-key'));
  assert.deepEqual(config, before);
  assert.equal(resolveSubAgentModel(config, 'active'), 'legacy-lite');
  config.model_profiles = { ...draft, enabled: true };
  assert.equal(resolveSubAgentModel(config, 'active'), 'active');
  assert.equal(resolveAuxiliaryModel(config, 'review').model, 'legacy-lite');
  config.model_profiles.assignments.background = 'main';
  assert.equal(resolveAuxiliaryModel(config, 'title').model, 'legacy-main');
  assert.equal(resolveAuxiliaryModel(config, 'review').model, 'legacy-lite');
  config.model_profiles.enabled = false;
  assert.equal(resolveSubAgentModel(config, 'active'), 'legacy-lite');
});

test('profile validation rejects broken references, duplicates, secrets and unsupported request fields before saving', async t => {
  const { config } = await isolated(t);
  const original = config.model_profiles;
  for (const fields of [{ timeout_ms: 999 }, { timeout_ms: 1800001 }, { max_context_tokens: -1 },
    { max_output_tokens: 1.2 }, { api_key: 'not-here' }, { endpoint: 'not-here' }, { model: ' ' },
    { id: '__proto__' }, { reasoning: 'unknown' }, { reasoning_send_disabled: 'false' }, { vision: 'false' }]) {
    const next = structuredClone(original);
    Object.assign(next.profiles[0], fields);
    assert.throws(() => validateModelProfileSettings(next));
  }
  assert.throws(() => validateModelProfileSettings({ ...original, profiles: [...original.profiles, original.profiles[0]] }));
  assert.throws(() => validateModelProfileSettings({ ...original, assignments: {} }));
  await assert.rejects(setConfigValue('model_profiles.assignments.review', 'missing'), /Unknown profile/);
  assert.deepEqual((await loadConfig()).model_profiles, original);
});

test('equal model IDs keep per-purpose reasoning, timeout, token and vision settings', () => {
  const config = fixture();
  const main = resolveProfileConfig(config);
  const child = resolveProfileConfig(main, 'subagent');
  assert.equal(main.model.name, child.model.name);
  assert.equal(resolveModelReasoningEffort(main), 'auto');
  assert.equal(resolveModelReasoningEffort(child), 'medium');
  assert.equal(resolveModelTimeoutMs(child), 80500);
  assert.equal(resolveModelTimeoutMs(main), 39000);
  assert.equal(modelSupportsVision(main), true);
  assert.equal(modelSupportsVision(child), false);
  assert.equal(main.model.max_context_tokens, 64000);
  assert.equal(child.model.max_output_tokens, 512);
  assert.equal(resolveAuxiliaryModel(child).model, 'Qwen3.8-fast');
  assert.equal(resolveAuxiliaryModel(child, 'compact').reasoningEffort, 'off');
  assert.equal(resolveAuxiliaryModel(child, 'review').reasoningEffort, 'medium');
  assert.equal(config.model.name, 'legacy-main');
  assert.equal(config.gateway.timeout_ms, 15000);
  config.model_profiles.profiles[0].max_retries = 4;
  assert.equal(resolveProfileConfig(config).gateway.max_retries, 4);
  assert.equal(resolveProfileConfig(config, 'subagent').gateway.max_retries, 0);
  assert.throws(() => validateModelProfileSettings({
    ...config.model_profiles,
    profiles: [{ ...config.model_profiles.profiles[0], max_retries: -1 }],
  }));
});

test('title and auto review issue separate requests through the same connection, with independent limits', async t => {
  const { config, dir } = await isolated(t);
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return completion(calls.length === 1 ? '🪄 Demo' : '{"risk":"low","description":"status","sideEffects":"none","recommendation":"allow"}');
  };
  await generateSessionTitle({ userText: 'hello', config });
  const verdict = await evaluateCommandWithLLM({ command: 'git status', config, workspaceRoot: dir });
  assert.equal(verdict.failed, false);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call => call.url === config.gateway.base_url + '/chat/completions' && call.body.model === model));
  assert.equal(Object.hasOwn(calls[0].body, 'enable_thinking'), false);
  assert.equal(calls[0].body.max_tokens, 160);
  assert.equal(calls[1].body.enable_thinking, true);
  assert.ok(calls[1].body.max_tokens <= 512);
});

test('streamed delegation uses worker settings, while fork, plan steps and active session retain their own settings', async t => {
  const { config, dir } = await isolated(t);
  const session = await createSession(dir);
  const runtime = await createChatRuntime({ session, config, systemPrompt: 'Test', workspaceRoot: dir });
  t.after(() => runtime.dispose());
  const bodies = [];
  const events = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (!body.stream) return completion('🪄 Fixture');
    bodies.push(body);
    if (bodies.length === 1) return stream({ tool_calls: [
      { index: 0, id: 'sub', function: { name: 'run_subagent', arguments: JSON.stringify({ prompt: 'Inspect this fixture', name: 'David', tools: ['read'] }) } },
      { index: 1, id: 'fork', function: { name: 'fork_task', arguments: JSON.stringify({ prompt: 'Check sibling branch', name: 'Mira' }) } },
    ] }, 'tool_calls');
    return stream({ content: 'Fixture completed.' });
  };
  assert.equal(runtime.getRuntimeState().mainModel, model);
  assert.equal(runtime.getRuntimeState().fastModel, 'Qwen3.8-fast');
  assert.equal(runtime.getRuntimeState().maxContextTokens, 64000);
  await runtime.submitMessage({ text: 'Delegate checks.' }, event => events.push(event));
  const target = bodies.find(body => body.messages.some(m => m.role === 'user' && String(m.content).includes('Inspect this fixture')));
  const fork = bodies.find(body => body.messages.some(m => m.role === 'user' && String(m.content).includes('Branch task:\nCheck sibling branch')));
  assert.ok(target && fork);
  assert.equal(target.enable_thinking, true);
  assert.equal(target.max_tokens, 512);
  assert.equal(target.model, model);
  assert.equal(events.find(e => e.type === 'plan:step_start' && e.toolCallId === 'sub')?.model, target.model);
  assert.equal(Object.hasOwn(fork, 'enable_thinking'), false);
  assert.equal(Object.hasOwn(bodies.at(-1), 'enable_thinking'), false);
  assert.equal(bodies.at(-1).model, model);
  await runSubAgentTask({ role: 'tester', task: 'Test fixture', config, planStep: true,
    parentSession: session, model: 'Qwen3.8-custom-turn', systemPrompt: 'Test', workspaceRoot: dir });
  assert.equal(bodies.at(-1).model, 'Qwen3.8-custom-turn');
  assert.equal(Object.hasOwn(bodies.at(-1), 'enable_thinking'), false);
});

test('quick reasoning is local to the runtime; reload can change profiles and restore legacy defaults', async t => {
  const { config, dir } = await isolated(t);
  const session = await createSession(dir);
  const runtime = await createChatRuntime({ session, config, systemPrompt: 'Test', workspaceRoot: dir });
  t.after(() => runtime.dispose());
  await runtime.setReasoningEffort('off');
  assert.equal(runtime.getRuntimeState().reasoningEnabled, false);
  await runtime.reloadConfig();
  assert.equal(runtime.getRuntimeState().reasoningEnabled, false);
  assert.equal((await loadConfig()).model_profiles.profiles[0].reasoning, 'auto');
  await setConfigValue('model_profiles.assignments.main', 'quick');
  await runtime.reloadConfig();
  assert.equal(runtime.getRuntimeState().model, 'Qwen3.8-fast');
  await setConfigValue('model_profiles.enabled', false);
  await runtime.reloadConfig();
  assert.equal(runtime.getRuntimeState().model, 'legacy-main');
  assert.equal(runtime.getRuntimeState().fastModel, 'legacy-lite');
});

test('automatic overflow recovery uses the compact profile and retries the parent on its original model', async t => {
  const { config, dir } = await isolated(t);
  config.model_profiles.assignments.compact = 'quick';
  config.model_profiles.assignments.background = 'think';
  await saveConfig(config);
  const session = await createSession(dir);
  session.messages.push(
    { role: 'user', content: 'Previous work '.repeat(1000) },
    { role: 'assistant', content: 'Previous reply.' },
  );
  const runtime = await createChatRuntime({ session, config, workspaceRoot: dir, systemPrompt: 'Test' });
  t.after(() => runtime.dispose());
  const calls = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (!body.stream && body.model === model) return completion('🪄 Fixture');
    calls.push(body);
    if (calls.length === 1) return Response.json({ error: { message: 'maximum context length exceeded' } }, { status: 400 });
    return body.stream ? stream({ content: 'Done.' }) : completion('Fixture summary');
  };
  await runtime.submitMessage({ text: 'Continue the fixture.' });
  assert.deepEqual(calls.map(body => body.model), [model, 'Qwen3.8-fast', model]);
  assert.equal(calls[1].enable_thinking, false);
  assert.equal(Object.hasOwn(calls[2], 'enable_thinking'), false);
});

test('Goal retries work and acceptance independently over HTTP without repeating completed work', async t => {
  const { config, dir } = await isolated(t);
  const work = [];
  const reviews = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    if (body.stream) {
      work.push(body);
      if (work.length === 1) return res.writeHead(503).end('temporary');
      res.setHeader('content-type', 'text/event-stream');
      return res.end(await stream({ content: 'Bonjour' }).text());
    }
    res.setHeader('content-type', 'application/json');
    if (!body.system?.startsWith('Independently assess')) return res.end(await completion('Title').text());
    reviews.push(body);
    if (reviews.length === 1) return; // Let the first request time out.
    const verdict = { verdict: 'done', delivery: 'text_only', reason: 'Verified',
      checks: reviews.length === 2 ? [] : [{ criterionId: 'c1', quote: 'Bonjour' }] };
    res.end(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(verdict) }], stop_reason: 'end_turn' }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  config.gateway.base_url = base + '/v1';
  config.model_profiles.connections = [{ id: 'other', name: 'Other', protocol: 'anthropic', base_url: base, api_key: 'fixture' }];
  config.model_profiles.profiles.find(p => p.id === 'code').max_retries = 1;
  Object.assign(config.model_profiles.profiles.find(p => p.id === 'quick'), {
    connection_id: 'other', timeout_ms: 1500, max_retries: 2, max_output_tokens: 3072,
  });
  await saveConfig(config);
  const session = await createSession(dir);
  const runtime = await createChatRuntime({ session, config, workspaceRoot: dir, systemPrompt: 'Fixture' });
  t.after(() => runtime.dispose());
  const { goalState } = await runtime.submitMessage({ goalState: {
    objective: 'Translate hello to French', roundLimit: 1, autoContinue: true,
  } });
  assert.equal(goalState.status, 'completed', goalState.reason);
  assert.equal(goalState.iteration, 1);
  assert.equal(work.length, 2);
  assert.deepEqual(work[0], work[1]);
  assert.equal(reviews.length, 3);
  assert.ok(reviews.every(r => r.model === 'Qwen3.8-fast' && r.max_tokens === 3072 && !r.tools));
  assert.deepEqual(reviews[0].messages, reviews[2].messages);
  assert.match(reviews[2].system, /previous review was incomplete/);
});

test('two actual gateways isolate credentials across same-model profiles and session overrides', async t => {
  const { config, dir } = await isolated(t);
  const requests = [];
  async function listen(protocol) {
    const server = createServer(async (req, res) => {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      requests.push({ protocol, url: req.url, headers: req.headers, body });
      if (protocol === 'anthropic') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ content: [{ type: 'text', text: 'Fixture title' }], stop_reason: 'end_turn' }));
      } else if (body.stream) {
        res.setHeader('content-type', 'text/event-stream');
        res.end(await stream({ content: 'Done.' }).text());
      } else {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content: '{"risk":"low","recommendation":"allow","reason":"fixture"}' } }] }));
      }
    });
    t.after(() => new Promise(resolve => server.close(resolve)));
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${server.address().port}/v1`;
  }
  const legacy = await listen('openai-compatible');
  const other = (await listen('anthropic')).slice(0, -3);
  config.gateway.base_url = legacy;
  config.model_profiles.connections = [{ id: 'vendor', name: 'Other', protocol: 'anthropic', base_url: other, api_key: 'vendor-key' }];
  config.model_profiles.profiles.find(profile => profile.id === 'label').connection_id = 'vendor';
  assert.equal(getModelProfileSettings(config).connections[0].hasApiKey, true);
  assert.equal(JSON.stringify(getModelProfileSettings(config)).includes('vendor-key'), false);
  for (const suffix of ['?key=bad', '#bad']) {
    assert.throws(() => validateModelProfileSettings({ ...config.model_profiles,
      connections: [{ ...config.model_profiles.connections[0], base_url: other + suffix }] }), /Invalid connection URL/);
  }
  await saveConfig(config);
  const session = await createSession(dir);
  const runtime = await createChatRuntime({ session, config: await loadConfig(), workspaceRoot: dir, systemPrompt: 'Test' });
  t.after(() => runtime.dispose());
  assert.ok(await runtime.setReasoningEffort('off', { purpose: 'subagent' }));
  assert.ok(await runtime.setReasoningEffort('off', { purpose: 'background' }));
  assert.ok(await runtime.setReasoningEffort('high'));
  const { reasoningByPurpose } = runtime.getRuntimeState();
  assert.equal(reasoningByPurpose.main.enabled, true);
  assert.equal(reasoningByPurpose.main.inherited, false);
  assert.equal(reasoningByPurpose.subagent.enabled, false);
  assert.equal(reasoningByPurpose.background.enabled, false);
  const projected = await runtime.reloadConfig();
  await runSubAgentTask({ role: 'tester', task: 'Fixture only', config: projected, parentSession: session, workspaceRoot: dir });
  await generateSessionTitle({ userText: 'Fixture', config: projected });
  await evaluateCommandWithLLM({ command: 'pwd', config: projected, workspaceRoot: dir });
  assert.deepEqual(requests.map(item => [item.url, item.headers.authorization, item.headers['x-api-key'], item.body.model]), [
    ['/v1/chat/completions', 'Bearer fixture-key', undefined, model],
    ['/v1/messages', undefined, 'vendor-key', model],
    ['/v1/chat/completions', 'Bearer fixture-key', undefined, model],
  ]);
  assert.equal(requests[0].body.enable_thinking, false);
  assert.equal(requests[2].body.enable_thinking, true);
  assert.ok(await runtime.setReasoningEffort('inherit', { purpose: 'subagent' }));
  assert.equal(runtime.getRuntimeState().reasoningByPurpose.subagent.inherited, true);
  assert.equal(runtime.getRuntimeState().reasoningByPurpose.background.inherited, false);
});

test('a subagent following the main model does not inherit the main tab’s temporary effort', () => {
  const config = fixture();
  config.model_profiles.assignments.subagent = '';
  config.runtime = { reasoningOverrides: { main: 'high' } };
  const main = resolveProfileConfig(config);
  const child = resolveProfileConfig(main, 'subagent');
  assert.equal(child.model.name, main.model.name);
  assert.equal(child.gateway.base_url, main.gateway.base_url);
  assert.equal(resolveModelReasoningEffort(main), 'high');
  assert.equal(resolveModelReasoningEffort(child), 'auto');
  main.runtime.reasoningOverrides = { main: 'high', subagent: 'low' };
  assert.equal(resolveModelReasoningEffort(resolveProfileConfig(main, 'subagent')), 'low');
});

test('profile reasoning keys are constrained by path and provider, including legacy bindings', () => {
  const input = fixture().model_profiles;
  for (const key of ['model', 'tools', 'messages', 'api_key', 'permissions', 'constructor.effort',
    '__proto__.effort', 'reasoning.__proto__', 'reasoning.effort.x', 'reasoning[effort]', {}, 123]) {
    input.profiles[0].reasoning_parameter = key;
    assert.throws(() => validateModelProfileSettings(input), /reasoning_parameter/);
  }
  input.profiles[0].reasoning_parameter = ' reasoning.effort ';
  assert.equal(validateModelProfileSettings(input).profiles[0].reasoning_parameter, 'reasoning.effort');
  assert.throws(() => validateModelProfileSettings(input, 'anthropic'), /openai-compatible/);
  input.connections = [{ id: 'native', name: 'Native', protocol: 'anthropic', base_url: 'https://example.com' }];
  input.profiles[0].connection_id = 'native';
  assert.throws(() => validateModelProfileSettings(input), /openai-compatible/);
  input.profiles[0].reasoning_parameter = ' ';
  assert.ok(!Object.hasOwn(validateModelProfileSettings(input).profiles[0], 'reasoning_parameter'));
});

test('Off can omit native and custom reasoning fields independently per saved profile', async t => {
  const { config, dir } = await isolated(t);
  const [main, , quick, title] = config.model_profiles.profiles;
  Object.assign(main, { reasoning: 'off', reasoning_send_disabled: false, reasoning_parameter: 'enable_thinking' });
  Object.assign(title, { reasoning: 'off', reasoning_send_disabled: false });
  await saveConfig(config);
  const saved = await loadConfig();
  const projected = resolveProfileConfig(saved);
  assert.equal(projected.model.reasoning_enabled, false);
  assert.equal(resolveModelReasoningEffort(saved), 'auto');
  assert.equal(resolveAuxiliaryModel(saved, 'background').reasoningEffort, 'off');
  quick.reasoning_send_disabled = false;
  assert.equal(resolveModelReasoningEffort(config, true), 'auto');
  const session = await createSession(dir);
  const runtime = await createChatRuntime({ session, config: saved, systemPrompt: 'Test', workspaceRoot: dir });
  t.after(() => runtime.dispose());
  const calls = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    return body.stream ? stream({ content: 'Done.' }) : completion('Demo');
  };
  await runtime.submitMessage({ text: 'Hello' });
  await generateSessionTitle({ userText: 'Fixture', config: projected });
  assert.ok(calls.some(body => body.stream));
  assert.ok(calls.some(body => body.max_tokens === 160));
  for (const body of calls) {
    for (const key of ['enable_thinking', 'thinking', 'reasoning', 'reasoning_effort', 'chat_template_kwargs']) {
      assert.ok(!Object.hasOwn(body, key), key);
    }
  }
});

test('custom reasoning replaces provider defaults for streams, title and review without cross-profile leakage', async t => {
  const { config, dir } = await isolated(t);
  const [main, worker, quick, title] = config.model_profiles.profiles;
  Object.assign(main, { reasoning_parameter: 'reasoning.effort', reasoning: 'xhigh', max_output_tokens: 4096 });
  Object.assign(worker, { reasoning_parameter: 'thinking_level' });
  Object.assign(quick, { reasoning_parameter: 'chat_template_kwargs.enable_thinking' });
  Object.assign(title, { reasoning_parameter: 'reasoning_effort', reasoning: 'off' });
  config.model.max_context_tokens = 120000;
  await saveConfig(config);
  const saved = await loadConfig();
  const projected = resolveProfileConfig(saved);
  assert.equal(projected.model.max_context_tokens, 64000);
  assert.equal(resolveProfileConfig(projected, 'subagent').model.max_context_tokens, 120000);
  assert.equal(resolveAuxiliaryModel(projected, 'compact').reasoningParameter, 'chat_template_kwargs.enable_thinking');
  const session = await createSession(dir);
  const runtime = await createChatRuntime({ session, config: saved, systemPrompt: 'Test', workspaceRoot: dir });
  t.after(() => runtime.dispose());
  const calls = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    return body.stream ? stream({ content: 'Done.' }) : completion(body.max_tokens === 160
      ? '🪄 Demo' : '{"risk":"low","description":"status","sideEffects":"none","recommendation":"allow"}');
  };
  await runtime.submitMessage({ text: 'Hello' });
  await runSubAgentTask({ role: 'tester', task: 'Fixture only', config: projected, parentSession: session, workspaceRoot: dir });
  await generateSessionTitle({ userText: 'Fixture', config: projected });
  await evaluateCommandWithLLM({ command: 'pwd', config: projected, workspaceRoot: dir });
  const [primary, child] = calls.filter(body => body.stream);
  assert.deepEqual(primary.reasoning, { effort: 'xhigh' });
  assert.equal(primary.max_tokens, 4096);
  assert.equal(child.thinking_level, 'medium');
  assert.equal(child.max_tokens, 512);
  assert.equal(child.reasoning, undefined);
  assert.equal(calls.at(-2).reasoning_effort, 'none');
  assert.equal(calls.at(-1).thinking_level, 'medium');
  assert.ok(calls.every(body => !Object.hasOwn(body, 'enable_thinking')));
});

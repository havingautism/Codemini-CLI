import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_LITE_TIMEOUT_MS,
  resolveAuxiliaryModel,
  resolveLiteTimeoutMs,
  resolveModelTimeoutMs,
} from '../src/core/model-settings.js';
import { WEB_CONFIG_INTEGER_LIMITS } from '../codemini-web/shared/web-config-policy.js';
import { getModelProfileSettings, validateModelProfileSettings } from '../src/core/model-profiles.js';
import { loadConfig } from '../src/core/config-store.js';
import { evaluateCommandWithLLM } from '../src/core/command-evaluator.js';
import { generateSessionTitle } from '../src/core/chat-runtime.js';
import { evaluateSessionMemory } from '../src/core/memory-session-review.js';
import { createLlmWorkerHooks } from '../src/core/memory/runtime.js';
import { beginGoalState, normalizeGoalRequest, runGoalState } from '../src/core/goal-mode.js';
import { createSession } from '../src/core/session-store.js';
import { closeSqliteDatabasesForTests } from '../src/core/sqlite-database.js';
import { resolveOpenAICompatibleReasoning } from '../src/core/provider/reasoning-effort.js';

async function withHome(t, config) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-lite-options-'));
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  process.env.CODEMINI_GLOBAL_DIR = dir;
  closeSqliteDatabasesForTests();
  if (config) await fs.writeFile(path.join(dir, 'config.json'), JSON.stringify(config));
  t.after(async () => {
    closeSqliteDatabasesForTests();
    if (previous === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  return dir;
}

function recordTimeouts(t) {
  const original = AbortSignal.timeout;
  const seen = [];
  AbortSignal.timeout = function patched(ms) {
    seen.push(ms);
    return original.call(AbortSignal, ms);
  };
  t.after(() => { AbortSignal.timeout = original; });
  return seen;
}

function mockGateway(t, reply) {
  const original = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    requests.push(body);
    return Response.json({ choices: [{ message: { content: reply(body) }, finish_reason: 'stop' }] });
  };
  t.after(() => { globalThis.fetch = original; });
  return requests;
}

const liteConfig = (extra = {}) => ({
  sdk: { provider: 'openai-compatible' },
  gateway: { base_url: 'http://127.0.0.1:9/v1', api_key: 'test', timeout_ms: 1800000 },
  model: {
    name: 'qwen3.6-main',
    fast_name: 'QWEN3.6-27B-LB',
    fast_enabled: true,
    fast_reasoning_enabled: true,
    fast_reasoning_auto: false,
    fast_reasoning_effort: 'low',
    ...extra,
  },
});

test('the auxiliary model carries the Lite reasoning profile and the Lite timeout', () => {
  const config = liteConfig({ fast_timeout_ms: 90000 });
  assert.deepEqual(resolveAuxiliaryModel(config), { model: 'QWEN3.6-27B-LB', reasoningEffort: 'low', timeoutMs: 90000 });
  assert.equal(resolveLiteTimeoutMs(liteConfig()), DEFAULT_LITE_TIMEOUT_MS);
  assert.equal(resolveLiteTimeoutMs(liteConfig({ fast_timeout_ms: '45000' })), 45000);
  assert.equal(resolveLiteTimeoutMs(liteConfig({ fast_timeout_ms: 10 })), 1000);
  assert.equal(resolveLiteTimeoutMs(liteConfig({ fast_timeout_ms: 'abc' })), DEFAULT_LITE_TIMEOUT_MS);
  assert.equal(resolveLiteTimeoutMs(liteConfig({ fast_timeout_ms: 0 })), DEFAULT_LITE_TIMEOUT_MS);
});

test('config normalization defaults and bounds model.fast_timeout_ms', async (t) => {
  const dir = await withHome(t, { model: { fast_timeout_ms: 200 } });
  assert.equal((await loadConfig()).model.fast_timeout_ms, 1000);
  await fs.writeFile(path.join(dir, 'config.json'), JSON.stringify({ model: {} }));
  assert.equal((await loadConfig()).model.fast_timeout_ms, 60000);
  await fs.writeFile(path.join(dir, 'config.json'), JSON.stringify({ model: { fast_timeout_ms: '120000' } }));
  assert.equal((await loadConfig()).model.fast_timeout_ms, 120000);
});

test('automatic command review sends the Lite thinking setting and uses the Lite timeout', async (t) => {
  await withHome(t);
  const timeouts = recordTimeouts(t);
  const requests = mockGateway(t, () => '{"risk":"low","description":"lists","sideEffects":"none","recommendation":"allow"}');
  const wire = (body) => ({ enable_thinking: body.enable_thinking });

  let result = await evaluateCommandWithLLM({ command: 'git status', config: liteConfig({ fast_timeout_ms: 90000 }) });
  assert.equal(result.failed, false);
  assert.equal(requests.at(-1).model, 'QWEN3.6-27B-LB');
  assert.deepEqual(wire(requests.at(-1)), { enable_thinking: true });
  assert.equal(timeouts.at(-1), 90000);

  // Thinking off, and the user asked to send the off parameter.
  await evaluateCommandWithLLM({ command: 'git status', config: liteConfig({
    fast_reasoning_enabled: false, fast_reasoning_send_disabled: true }) });
  assert.deepEqual(wire(requests.at(-1)), { enable_thinking: false });
  assert.equal(timeouts.at(-1), DEFAULT_LITE_TIMEOUT_MS);

  // Default Lite profile is automatic thinking: no parameter is sent, as for the main loop.
  await evaluateCommandWithLLM({ command: 'git status', config: liteConfig({ fast_reasoning_auto: true }) });
  assert.equal(Object.hasOwn(requests.at(-1), 'enable_thinking'), false);
});

test('automatic command review timeout is reported as a failed review, not an allow', async (t) => {
  await withHome(t);
  const original = globalThis.fetch;
  globalThis.fetch = async () => { throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }); };
  t.after(() => { globalThis.fetch = original; });
  const result = await evaluateCommandWithLLM({ command: 'git status', config: liteConfig() });
  assert.equal(result.failed, true);
  assert.equal(result.failureReason, 'timeout');
  assert.equal(result.recommendation, 'deny');
});

test('session titles and memory session review use the Lite timeout', async (t) => {
  const config = liteConfig({ fast_timeout_ms: 75000 });
  await withHome(t, config);
  const timeouts = recordTimeouts(t);
  mockGateway(t, (body) => body.messages[0].content.includes('sidebar title') ? '🧪 title' : '{"candidates":[]}');

  await generateSessionTitle({ userText: 'hello', config });
  assert.equal(timeouts.at(-1), 75000);

  await evaluateSessionMemory({
    session: { id: 'test' }, messages: [{ role: 'user', content: 'test' }], config, maxInputChars: 2000,
    judge: { enabled: false, preflight: async () => ({ extract: true }) },
  });
  assert.equal(timeouts.at(-1), 75000);
});

test('memory worker extraction uses the Lite reasoning profile and timeout', async () => {
  const calls = [];
  const config = liteConfig({ fast_timeout_ms: 80000 });
  const hooks = createLlmWorkerHooks({ config, complete: async (request) => { calls.push(request); return { text: '{"candidates":[]}' }; } });
  await hooks.extractor({ sessionId: 's', records: [], known: [] }).catch(() => {});
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, 'QWEN3.6-27B-LB');
  assert.equal(calls[0].reasoningEffort, 'low');
  assert.equal(calls[0].timeoutMs, 80000);
});

test('goal judge uses the Lite reasoning profile and timeout', async (t) => {
  const dir = await withHome(t);
  const timeouts = recordTimeouts(t);
  const requests = mockGateway(t, () => JSON.stringify({ verdict: 'continue', reason: 'Keep going.' }));
  const config = liteConfig({ fast_timeout_ms: 70000 });
  const session = await createSession(dir);
  const { goalState } = beginGoalState(session.id, normalizeGoalRequest({ objective: 'Check output', roundLimit: 2 }));
  await runGoalState({
    session,
    goalState,
    config,
    signal: new AbortController().signal,
    shouldYield: () => false,
    execute: async () => ({ type: 'assistant', text: 'Inspected.' }),
  });
  const judge = requests.find((body) => body.model === 'QWEN3.6-27B-LB');
  assert.ok(judge, 'judge called the Lite model');
  assert.equal(judge.enable_thinking, true);
  assert.ok(timeouts.includes(70000), `timeouts seen: ${timeouts.join(',')}`);
});

test('compaction summary generator passes the Lite request options', async () => {
  const source = await fs.readFile(new URL('../src/core/chat-runtime.js', import.meta.url), 'utf8');
  const start = source.indexOf('function createCompactSummaryGenerator');
  const body = source.slice(start, source.indexOf('\n}\n', start));
  assert.match(body, /\.\.\.modelOptions/);
  assert.match(body, /timeoutMs: modelOptions\.timeoutMs/);
});

test('Qwen3 hybrid thinking wire shape for the Lite profile', () => {
  const baseUrl = 'http://gateway.internal/v1';
  assert.deepEqual(resolveOpenAICompatibleReasoning({ baseUrl, model: 'QWEN3.6-27B-LB', effort: 'low' }), { enable_thinking: true });
  assert.deepEqual(resolveOpenAICompatibleReasoning({ baseUrl, model: 'QWEN3.6-27B-LB', effort: 'off' }), { enable_thinking: false });
  assert.deepEqual(resolveOpenAICompatibleReasoning({ baseUrl, model: 'QWEN3.6-27B-LB', effort: 'auto' }), {});
});

test('the background profile editor exposes and preserves the Lite timeout in seconds', async () => {
  const config = liteConfig({ fast_timeout_ms: 75000 });
  const draft = getModelProfileSettings(config);
  const lite = draft.profiles.find(profile => profile.id === draft.assignments.background);
  assert.equal(lite.timeout_ms, 75000);
  const settings = await fs.readFile(new URL('../codemini-web/client/src/components/settings/SettingsModelProfiles.jsx', import.meta.url), 'utf8');
  assert.match(settings, /optionalNumber\("timeout_ms", "profileTimeout", 1000\)/);
  lite.timeout_ms = 90 * 1000;
  config.model_profiles = validateModelProfileSettings({ ...draft, enabled: true });
  assert.equal(resolveAuxiliaryModel(config).timeoutMs, 90000);
  for (const locale of ['en', 'zh']) {
    const text = await fs.readFile(new URL(`../codemini-web/client/i18n/${locale}.js`, import.meta.url), 'utf8');
    assert.match(text, /profileTimeout:/);
    assert.match(text, /modelProfilePurpose_background:/);
  }
});

test('Lite timeouts use the same defaults and bounds in settings and runtime', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-lite-timeout-'));
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  process.env.CODEMINI_GLOBAL_DIR = directory;
  t.after(async () => {
    if (previous === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous;
    await fs.rm(directory, { recursive: true, force: true });
  });
  const bounds = WEB_CONFIG_INTEGER_LIMITS['model.fast_timeout_ms'];
  assert.deepEqual(bounds, { min: 1000, max: 1800000 });
  const config = { gateway: { timeout_ms: 123456 }, model: { fast_name: 'fast', fast_timeout_ms: 4321 } };
  assert.equal(resolveModelTimeoutMs(config), 123456);
  config.runtime = { use_fast_model: true };
  assert.equal(resolveModelTimeoutMs(config), 4321);
  config.model.fast_enabled = false;
  assert.equal(resolveModelTimeoutMs(config), 123456);
  assert.equal((await loadConfig()).model.fast_timeout_ms, DEFAULT_LITE_TIMEOUT_MS);
  for (const [input, output] of [['abc', 60000], [0, 60000], [10, 1000], ['120000', 120000], [4294967296, 1800000]]) {
    const model = { fast_timeout_ms: input };
    assert.equal(resolveLiteTimeoutMs({ model }), output);
    assert.equal(resolveAuxiliaryModel({ model: { ...model, fast_name: 'fixture-lite' } }).timeoutMs, output);
    await fs.writeFile(path.join(directory, 'config.json'), JSON.stringify({ model }));
    assert.equal((await loadConfig()).model.fast_timeout_ms, output);
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { closeSqliteDatabasesForTests } from '../src/core/sqlite-database.js';
import { loadSession, saveSession } from '../src/core/session-store.js';
import { createFeishuBridge, buildCarrySummary } from '../src/core/feishu/bridge.js';
import { normalizeFeishuConfig, retiredFeishuKeys } from '../src/core/feishu/config.js';
import { createKeyedQueue } from '../src/core/feishu/keyed-queue.js';
import { chunkText } from '../src/core/feishu/output.js';
import { getFeishuBinding } from '../src/core/feishu/store.js';

async function isolated(t) {
  closeSqliteDatabasesForTests();
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'feishu-bridge-'));
  process.env.CODEMINI_GLOBAL_DIR = directory;
  t.after(async () => {
    closeSqliteDatabasesForTests();
    if (previous === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous;
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 8 });
  });
  return directory;
}

function fakeReplies() {
  const texts = [];
  return {
    texts,
    reply: async (payload) => { texts.push(payload); },
    lastText: () => texts.at(-1)?.text || '',
  };
}

function fakeTimers() {
  const timers = [];
  return {
    setTimer: (fn, ms) => { const timer = { fn, ms, cleared: false }; timers.push(timer); return timer; },
    clearTimer: (timer) => { if (timer) timer.cleared = true; },
    fireAll: () => { for (const timer of timers.splice(0)) if (!timer.cleared) timer.fn(); },
  };
}

/** Runner whose turns finish only when the test says so. */
function controlledRunner() {
  const calls = [];
  const waiters = [];
  return {
    calls,
    run(options) {
      const call = { ...options, done: Promise.withResolvers() };
      calls.push(call);
      options.signal?.addEventListener('abort', () => call.done.resolve({ type: 'assistant', text: '', aborted: true }));
      for (const waiter of waiters.splice(0)) waiter();
      return call.done.promise;
    },
    async waitForCalls(count) {
      while (calls.length < count) await new Promise((resolve) => waiters.push(resolve));
    },
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

function setup(t, dir, overrides = {}, runner = controlledRunner(), extra = {}) {
  const transport = fakeReplies();
  const timers = fakeTimers();
  let clock = Date.parse('2026-11-30T00:00:00Z');
  const feishu = normalizeFeishuConfig(overrides, { projectDir: dir });
  const bridge = createFeishuBridge({
    reply: transport.reply, feishu, runner, now: () => clock, log: { warn() {}, error() {} },
    setTimer: timers.setTimer, clearTimer: timers.clearTimer, ...extra,
  });
  // Same entry `codemini feishu run` uses; tests do not wait on the job here.
  const submit = (key, text) => bridge.submitLocal({ key, text });
  t.after(() => bridge.stop({ graceMs: 0 }));
  return { bridge, transport, timers, runner, feishu, submit, advance: (ms) => { clock += ms; } };
}

test('keyed queue: serial within a key, parallel across keys, capped globally', async () => {
  const queue = createKeyedQueue({ maxConcurrency: 2 });
  const log = [];
  const gates = {};
  const job = (name) => async () => { log.push(`start ${name}`); await new Promise((resolve) => { gates[name] = resolve; }); log.push(`end ${name}`); };
  queue.enqueue('a', job('a1'));
  queue.enqueue('a', job('a2'));
  queue.enqueue('b', job('b1'));
  queue.enqueue('c', job('c1'));
  await flush();
  assert.deepEqual(log, ['start a1', 'start b1']);
  gates.a1();
  await flush(); await flush();
  assert.deepEqual(log.slice(2), ['end a1', 'start c1']);
  gates.b1();
  await flush(); await flush();
  assert.ok(log.includes('start a2'));
  gates.c1(); gates.a2();
  await flush(); await flush();
  assert.equal(queue.runningCount, 0);
});

test('tasks for one key run in order on one persistent session; other keys run alongside', async (t) => {
  const dir = await isolated(t);
  const { bridge, runner, transport, submit } = setup(t, dir);
  await submit('p2p:ou_bruce', 'first');
  await submit('p2p:ou_bruce', 'second');
  await submit('group:oc_group', 'group task');
  await runner.waitForCalls(2);
  assert.deepEqual(runner.calls.map((call) => call.text), ['first', 'group task']);
  runner.calls[0].done.resolve({ type: 'assistant', text: 'reply one' });
  await runner.waitForCalls(3);
  assert.equal(runner.calls[2].text, 'second');
  assert.equal(runner.calls[2].session.id, runner.calls[0].session.id, 'same key keeps its session');
  assert.notEqual(runner.calls[1].session.id, runner.calls[0].session.id);
  runner.calls[1].done.resolve({ type: 'assistant', text: 'group reply' });
  runner.calls[2].done.resolve({ type: 'assistant', text: 'reply two' });
  await bridge.idle();
  assert.deepEqual(transport.texts.map((item) => item.text), ['reply one', 'group reply', 'reply two']);
  assert.equal(transport.texts[1].chatId, 'oc_group');
  const binding = getFeishuBinding('p2p:ou_bruce');
  assert.equal(binding.sessionId, runner.calls[0].session.id);
  assert.equal(binding.projectDir, dir);
});

test('/status, /stop and /new bypass the queue', async (t) => {
  const dir = await isolated(t);
  const { bridge, runner, transport, submit } = setup(t, dir);
  await submit('p2p:ou_bruce', 'long task');
  await submit('p2p:ou_bruce', 'queued task');
  await runner.waitForCalls(1);
  const firstSession = runner.calls[0].session.id;

  await submit('p2p:ou_bruce', '/status');
  assert.match(transport.lastText(), /运行中，排队 1 条/);
  assert.match(transport.lastText(), new RegExp(firstSession));
  assert.ok(transport.lastText().endsWith(`上次活跃：${getFeishuBinding('p2p:ou_bruce').lastActiveAt}`));

  await submit('p2p:ou_bruce', '/stop');
  await bridge.idle();
  assert.equal(runner.calls.length, 1, 'queued task was dropped');
  assert.ok(runner.calls[0].signal.aborted);
  const texts = transport.texts.map((item) => item.text);
  assert.ok(texts.includes('已停止当前任务，清掉排队 1 条。'), texts.join(' | '));
  assert.ok(texts.includes('⏹ 已停止'));

  await submit('p2p:ou_bruce', '/new');
  assert.match(transport.lastText(), /已开启新会话/);
  const rotated = getFeishuBinding('p2p:ou_bruce').sessionId;
  assert.notEqual(rotated, firstSession);
  await submit('p2p:ou_bruce', 'after new');
  await runner.waitForCalls(2);
  assert.equal(runner.calls[1].session.id, rotated);
  assert.equal(runner.calls[1].text, 'after new', 'manual /new carries nothing over');
  runner.calls[1].done.resolve({ type: 'assistant', text: 'fresh' });
  await bridge.idle();

  await submit('p2p:ou_bruce', '/stop');
  assert.equal(transport.lastText(), '当前没有在跑的任务。');
});

test('idle for 24h silently rotates to a new session that carries the old summary', async (t) => {
  const dir = await isolated(t);
  const { bridge, runner, transport, advance, submit } = setup(t, dir);
  await submit('p2p:ou_bruce', 'remember the codename is Falcon');
  await runner.waitForCalls(1);
  const old = runner.calls[0].session;
  old.messages.push({ role: 'user', content: 'remember the codename is Falcon' }, { role: 'assistant', content: 'Noted: Falcon.' });
  await saveSession(old);
  runner.calls[0].done.resolve({ type: 'assistant', text: 'Noted: Falcon.' });
  await bridge.idle();

  advance(23 * 3600 * 1000);
  await submit('p2p:ou_bruce', 'still here?');
  await runner.waitForCalls(2);
  assert.equal(runner.calls[1].session.id, old.id, 'activity within the window keeps the session');
  runner.calls[1].done.resolve({ type: 'assistant', text: 'yes' });
  await bridge.idle();

  advance(25 * 3600 * 1000);
  await submit('p2p:ou_bruce', 'what was the codename?');
  await runner.waitForCalls(3);
  const rotated = runner.calls[2];
  assert.notEqual(rotated.session.id, old.id);
  assert.equal(rotated.text, 'what was the codename?');
  assert.match(rotated.modelTextPrefix, /^<previous-session-summary>\n[\s\S]*Falcon[\s\S]*<\/previous-session-summary>\n\n$/);
  assert.equal(getFeishuBinding('p2p:ou_bruce').sessionId, rotated.session.id);
  assert.equal((await loadSession(old.id)).id, old.id, 'old session is kept');
  rotated.done.resolve({ type: 'assistant', text: 'Falcon' });
  await bridge.idle();
  assert.deepEqual(transport.texts.map(({ text }) => text), ['Noted: Falcon.', 'yes', 'Falcon']);
});

test('carry summary prefers the compaction checkpoint', () => {
  const summary = buildCarrySummary({
    compact: { view: [{ role: 'user', content: '<conversation-checkpoint>\nGoal: ship feishu\n</conversation-checkpoint>', compaction: { kind: 'summary' } }] },
    messages: [{ role: 'user', content: 'raw tail' }],
  });
  assert.equal(summary, 'Goal: ship feishu');
});

/** Runner that asks for approval once per turn and reports the decision. */
function approvingRunner() {
  const decisions = [];
  return {
    decisions,
    async run({ requestToolApproval }) {
      const decision = await requestToolApproval({ id: 'call-1', name: 'shell', arguments: { command: 'rm -rf build' } });
      decisions.push(decision);
      return { type: 'assistant', text: decision.approved ? 'ran it' : 'skipped it' };
    },
  };
}

test('progress texts stream before the final reply; long output is chunked in order', async (t) => {
  const dir = await isolated(t);
  const long = Array.from({ length: 300 }, (_, index) => `line ${index} ${'x'.repeat(30)}`).join('\n');
  const runner = {
    async run({ onEvent }) {
      onEvent({ type: 'assistant:response', text: 'Looking at the repo.', toolCalls: ['read'] });
      onEvent({ type: 'assistant:response', text: '', toolCalls: ['grep'] });
      return { type: 'assistant', text: long };
    },
  };
  const { bridge, transport, submit } = setup(t, dir, { max_message_chars: 2000 }, runner);
  await submit('p2p:ou_bruce', 'go');
  await bridge.idle();
  assert.equal(transport.texts[0].text, 'Looking at the repo.');
  const rest = transport.texts.slice(1);
  assert.ok(rest.length > 3);
  assert.ok(rest.every((item) => item.text.length <= 2000));
  assert.equal(rest.map((item) => item.text).join('\n'), long);
});

test('chunkText keeps code fences balanced across chunks', () => {
  const text = `intro\n\`\`\`js\n${Array.from({ length: 80 }, (_, index) => `const v${index} = ${index};`).join('\n')}\n\`\`\`\nouter`;
  const chunks = chunkText(text, 600);
  assert.ok(chunks.length > 1);
  for (const chunk of chunks) {
    assert.ok(chunk.length <= 600);
    assert.equal((chunk.match(/^\s*```/gm) || []).length % 2, 0, chunk);
  }
  assert.deepEqual(chunkText('   '), []);
});

test('config: full_access needs an explicit unlock; defaults are conservative', () => {
  const defaults = normalizeFeishuConfig({}, { projectDir: '/tmp/x' });
  assert.equal(defaults.approval_mode, 'auto');
  assert.equal(defaults.idle_reset_hours, 24);
  assert.equal(normalizeFeishuConfig({ approval_mode: 'full_access' }).approval_mode, 'auto');
  assert.equal(normalizeFeishuConfig({ approval_mode: 'full_access', allow_full_access: true }).approval_mode, 'full_access');
});

test('retired connection settings are named, never kept in the normalized config', () => {
  const raw = { app_id: 'cli_0123456789abcdef', app_secret: 's', ws_url: 'wss://x', allow_users: ['ou_a'], transport: './t.mjs', mode: 'code' };
  assert.deepEqual(retiredFeishuKeys(raw), ['transport', 'app_id', 'app_secret', 'ws_url', 'allow_users']);
  assert.deepEqual(retiredFeishuKeys({ mode: 'code', progress: false }), []);
  const normalized = normalizeFeishuConfig(raw, { projectDir: '/tmp/x' });
  for (const key of retiredFeishuKeys(raw)) assert.equal(Object.hasOwn(normalized, key), false, key);
});

test('local run path (codemini feishu run) uses the key binding and denies escalations', async (t) => {
  const dir = await isolated(t);
  const runner = approvingRunner();
  const { bridge } = setup(t, dir, {}, runner);
  const submitted = await bridge.submitLocal({ key: 'group:oc_cli', text: 'do it' });
  await submitted.job;
  await bridge.idle();
  assert.equal(runner.decisions[0].approved, false);
  assert.equal(getFeishuBinding('group:oc_cli').chatId, 'oc_cli');
  assert.throws(() => bridge.submitLocal({ key: 'bogus', text: 'x' }), /Invalid Feishu key/);
});

test('one-shot mode denies escalations without sending a card', async (t) => {
  const dir = await isolated(t);
  const runner = approvingRunner();
  const { bridge, transport } = setup(t, dir, {}, runner);
  const submitted = await bridge.submitLocal({ key: 'p2p:ou_bruce', text: 'do it' });
  const outcome = await submitted.job;
  await bridge.idle();
  assert.equal(runner.decisions[0].outcome, 'headless');
  assert.equal(outcome.text, 'skipped it');
  assert.deepEqual(transport.texts.map((item) => item.text), ['需要人工审批，一次性运行无法审批，已拒绝：rm -rf build', 'skipped it']);
});

test('bang commands never reach the agent', async (t) => {
  const dir = await isolated(t);
  const { bridge, runner, transport } = setup(t, dir);
  const submitted = await bridge.submitLocal({ key: 'p2p:ou_bruce', text: '!rm -rf .' });
  const outcome = await submitted.job;
  await bridge.idle();
  assert.equal(runner.calls.length, 0);
  assert.match(transport.lastText(), /不能用 !/);
  assert.equal(outcome.type, 'system');
});

test('a session that cannot be created fails the job and tells the chat', async (t) => {
  const dir = await isolated(t);
  const { bridge, transport } = setup(t, dir, {}, controlledRunner(), {
    sessions: {
      create: async () => { throw new Error('disk full'); },
      load: async () => null,
      save: async () => {},
    },
  });
  const submitted = await bridge.submitLocal({ key: 'p2p:ou_bruce', text: 'hello' });
  const outcome = await submitted.job;
  await bridge.idle();
  assert.ok(outcome.error);
  assert.match(transport.lastText(), /disk full/);
});

test('chunkText stays inside the limit when a fence line is huge', () => {
  const text = `\`\`\`${'x'.repeat(5000)}\ncode\n\`\`\``;
  const chunks = chunkText(text, 200);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((item) => item.length <= 200), chunks.map((item) => item.length).join(','));
});

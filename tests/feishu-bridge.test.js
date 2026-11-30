import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { closeSqliteDatabasesForTests } from '../src/core/sqlite-database.js';
import { loadSession, saveSession } from '../src/core/session-store.js';
import { createFeishuBridge, buildCarrySummary } from '../src/core/feishu/bridge.js';
import { normalizeFeishuConfig, feishuSessionKey } from '../src/core/feishu/config.js';
import { createKeyedQueue } from '../src/core/feishu/keyed-queue.js';
import { chunkText } from '../src/core/feishu/output.js';
import { loadFeishuTransport } from '../src/core/feishu/transport.js';
import { getFeishuBinding, acquireFeishuWorker, feishuWorkerStatus, releaseFeishuWorker } from '../src/core/feishu/store.js';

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

function fakeTransport() {
  const texts = [];
  const cards = [];
  const updates = [];
  let nextId = 0;
  return {
    texts, cards, updates,
    start: async () => {}, stop: async () => {},
    sendText: async (payload) => { texts.push(payload); return { messageId: `om_t${++nextId}` }; },
    sendCard: async (payload) => { cards.push(payload); return { messageId: `om_c${++nextId}` }; },
    updateCard: async (payload) => { updates.push(payload); },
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
let counter = 0;
const p2p = (text, extra = {}) => ({ messageId: `om_${++counter}`, chatId: 'oc_dm', chatType: 'p2p', senderId: 'ou_bruce', text, ...extra });
const group = (text, extra = {}) => ({ messageId: `om_${++counter}`, chatId: 'oc_group', chatType: 'group', senderId: 'ou_bruce', mentionedBot: true, text, ...extra });

function setup(t, dir, overrides = {}, runner = controlledRunner(), extra = {}) {
  const transport = fakeTransport();
  const timers = fakeTimers();
  let clock = Date.parse('2026-11-30T00:00:00Z');
  const feishu = normalizeFeishuConfig({ allow_users: ['ou_bruce', 'ou_teammate'], ...overrides }, { projectDir: dir });
  const bridge = createFeishuBridge({
    transport, feishu, runner, now: () => clock, log: { warn() {}, error() {} },
    setTimer: timers.setTimer, clearTimer: timers.clearTimer, ...extra,
  });
  t.after(() => bridge.stop({ graceMs: 0 }));
  return { bridge, transport, timers, runner, feishu, advance: (ms) => { clock += ms; } };
}

test('session keys: one per p2p user, one per group, per-thread only when enabled', () => {
  assert.equal(feishuSessionKey({ chatType: 'p2p', chatId: 'oc_dm', senderId: 'ou_1' }), 'p2p:ou_1');
  const threaded = { chatType: 'group', chatId: 'oc_g', senderId: 'ou_1', threadId: 'omt_9' };
  assert.equal(feishuSessionKey(threaded), 'group:oc_g');
  assert.equal(feishuSessionKey(threaded, { threadSessions: true }), 'group:oc_g:thread:omt_9');
  assert.equal(feishuSessionKey({ chatType: 'group', chatId: 'oc_g', rootId: 'om_r' }, { threadSessions: true }), 'group:oc_g:thread:om_r');
});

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

test('messages for one chat run in order on one persistent session; other chats run alongside', async (t) => {
  const dir = await isolated(t);
  const { bridge, runner, transport } = setup(t, dir);
  await bridge.handleMessage(p2p('first'));
  await bridge.handleMessage(p2p('second'));
  await bridge.handleMessage(group('group task'));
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
  assert.equal(transport.texts[0].chatId, 'oc_dm');
  assert.equal(transport.texts[1].chatId, 'oc_group');
  const binding = getFeishuBinding('p2p:ou_bruce');
  assert.equal(binding.sessionId, runner.calls[0].session.id);
  assert.equal(binding.chatId, 'oc_dm');
  assert.equal(binding.projectDir, dir);
});

test('duplicates, bots, unmentioned group chatter and strangers never reach the agent', async (t) => {
  const dir = await isolated(t);
  const { bridge, runner, transport } = setup(t, dir);
  const message = p2p('hello');
  await bridge.handleMessage(message);
  assert.deepEqual(await bridge.handleMessage(message), { ignored: 'duplicate' });
  assert.deepEqual(await bridge.handleMessage(group('chatter', { mentionedBot: false })), { ignored: 'no-mention' });
  assert.deepEqual(await bridge.handleMessage(p2p('hi', { senderType: 'bot' })), { ignored: 'bot' });
  assert.deepEqual(await bridge.handleMessage(p2p('let me in', { senderId: 'ou_stranger' })), { ignored: 'unauthorized' });
  assert.match(transport.lastText(), /ou_stranger/);
  await runner.waitForCalls(1);
  runner.calls[0].done.resolve({ type: 'assistant', text: 'ok' });
  await bridge.idle();
  assert.equal(runner.calls.length, 1);
});

test('allow_chats admits everyone in that group only', async (t) => {
  const dir = await isolated(t);
  const { bridge } = setup(t, dir, { allow_users: [], allow_chats: ['oc_group'] });
  assert.equal((await bridge.handleMessage(group('task', { senderId: 'ou_any' }))).queued, true);
  assert.deepEqual(await bridge.handleMessage(p2p('dm', { senderId: 'ou_any' })), { ignored: 'unauthorized' });
});

test('/status, /stop and /new bypass the queue', async (t) => {
  const dir = await isolated(t);
  const { bridge, runner, transport } = setup(t, dir);
  await bridge.handleMessage(p2p('long task'));
  await bridge.handleMessage(p2p('queued task'));
  await runner.waitForCalls(1);
  const firstSession = runner.calls[0].session.id;

  await bridge.handleMessage(p2p('/status'));
  assert.match(transport.lastText(), /运行中，排队 1 条/);
  assert.match(transport.lastText(), new RegExp(firstSession));

  await bridge.handleMessage(p2p('/stop'));
  await bridge.idle();
  assert.equal(runner.calls.length, 1, 'queued task was dropped');
  assert.ok(runner.calls[0].signal.aborted);
  const texts = transport.texts.map((item) => item.text);
  assert.ok(texts.includes('已停止当前任务，清掉排队 1 条。'), texts.join(' | '));
  assert.ok(texts.includes('⏹ 已停止'));

  await bridge.handleMessage(p2p('/new'));
  assert.match(transport.lastText(), /已开启新会话/);
  const rotated = getFeishuBinding('p2p:ou_bruce').sessionId;
  assert.notEqual(rotated, firstSession);
  await bridge.handleMessage(p2p('after new'));
  await runner.waitForCalls(2);
  assert.equal(runner.calls[1].session.id, rotated);
  assert.equal(runner.calls[1].text, 'after new', 'manual /new carries nothing over');
  runner.calls[1].done.resolve({ type: 'assistant', text: 'fresh' });
  await bridge.idle();

  await bridge.handleMessage(p2p('/stop'));
  assert.equal(transport.lastText(), '当前没有在跑的任务。');
});

test('idle for 24h rotates to a new session that carries the old summary', async (t) => {
  const dir = await isolated(t);
  const { bridge, runner, transport, advance } = setup(t, dir);
  await bridge.handleMessage(p2p('remember the codename is Falcon'));
  await runner.waitForCalls(1);
  const old = runner.calls[0].session;
  old.messages.push({ role: 'user', content: 'remember the codename is Falcon' }, { role: 'assistant', content: 'Noted: Falcon.' });
  await saveSession(old);
  runner.calls[0].done.resolve({ type: 'assistant', text: 'Noted: Falcon.' });
  await bridge.idle();

  advance(23 * 3600 * 1000);
  await bridge.handleMessage(p2p('still here?'));
  await runner.waitForCalls(2);
  assert.equal(runner.calls[1].session.id, old.id, 'activity within the window keeps the session');
  runner.calls[1].done.resolve({ type: 'assistant', text: 'yes' });
  await bridge.idle();

  advance(25 * 3600 * 1000);
  await bridge.handleMessage(p2p('what was the codename?'));
  await runner.waitForCalls(3);
  const rotated = runner.calls[2];
  assert.notEqual(rotated.session.id, old.id);
  assert.match(rotated.text, /^<previous-session-summary>\n[\s\S]*Falcon[\s\S]*<\/previous-session-summary>\n\nwhat was the codename\?$/);
  assert.equal(getFeishuBinding('p2p:ou_bruce').sessionId, rotated.session.id);
  assert.ok(transport.texts.some((item) => /自动开启新会话，并带上了上次会话的摘要/.test(item.text)));
  assert.equal((await loadSession(old.id)).id, old.id, 'old session is kept');
  rotated.done.resolve({ type: 'assistant', text: 'Falcon' });
  await bridge.idle();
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
  const started = [];
  return {
    decisions, started,
    async run({ requestToolApproval, sessionAllowStore, session }) {
      started.push({ session, sessionAllowStore });
      const decision = await requestToolApproval({
        id: 'call-1', name: 'shell', arguments: { command: 'rm -rf build' },
        approvalDetails: { risk: 'high', evaluation: { description: 'Deletes build output', recommendation: 'deny' } },
      });
      decisions.push(decision);
      return { type: 'assistant', text: decision.approved ? 'ran it' : 'skipped it' };
    },
  };
}

async function waitFor(predicate) {
  for (let index = 0; index < 200 && !predicate(); index += 1) await flush();
  assert.ok(predicate(), 'condition not reached');
}

test('approval card: once and always approve, reject denies; cards are updated', async (t) => {
  const dir = await isolated(t);
  const runner = approvingRunner();
  const { bridge, transport } = setup(t, dir, {}, runner);
  for (const [index, decision] of ['once', 'always', 'reject'].entries()) {
    await bridge.handleMessage(p2p(`task ${decision}`));
    await waitFor(() => transport.cards.length === index + 1);
    const card = transport.cards[index].card;
    assert.equal(card.schema, '2.0');
    assert.match(JSON.stringify(card), /rm -rf build/);
    assert.match(JSON.stringify(card), /high/);
    const buttons = JSON.stringify(card).match(/"decision":"(once|always|reject)"/g);
    assert.deepEqual(buttons, ['"decision":"once"', '"decision":"always"', '"decision":"reject"']);
    const approvalId = card.body.elements.at(-1).columns[0].elements[0].behaviors[0].value.approvalId;
    const toast = await bridge.handleCardAction({ operatorId: 'ou_bruce', value: { kind: 'codemini_approval', approvalId, decision } });
    assert.ok(toast.toast);
    await bridge.idle();
  }
  assert.deepEqual(runner.decisions.map(({ approved, always, outcome }) => ({ approved, always: Boolean(always), outcome })), [
    { approved: true, always: false, outcome: 'once' },
    { approved: true, always: true, outcome: 'always' },
    { approved: false, always: false, outcome: 'reject' },
  ]);
  assert.equal(transport.updates.length, 3);
  assert.deepEqual(transport.texts.map((item) => item.text), ['ran it', 'ran it', 'skipped it']);
  // "always" lives in a per-session, memory-only store handed to the runtime.
  assert.equal(runner.started[0].sessionAllowStore, runner.started[1].sessionAllowStore);
  assert.equal(bridge.allowStoreFor(runner.started[0].session.id), runner.started[0].sessionAllowStore);
});

test('approval: strangers cannot click, stale clicks are refused, timeout denies', async (t) => {
  const dir = await isolated(t);
  const runner = approvingRunner();
  const { bridge, transport, timers } = setup(t, dir, { allow_users: ['ou_bruce'] }, runner);
  await bridge.handleMessage(p2p('task'));
  await waitFor(() => transport.cards.length === 1);
  const approvalId = transport.cards[0].card.body.elements.at(-1).columns[0].elements[0].behaviors[0].value.approvalId;
  assert.deepEqual(await bridge.handleCardAction({ operatorId: 'ou_other', value: { kind: 'codemini_approval', approvalId, decision: 'once' } }), { toast: '你没有审批权限' });
  timers.fireAll();
  await bridge.idle();
  assert.equal(runner.decisions[0].approved, false);
  assert.equal(runner.decisions[0].outcome, 'timeout');
  assert.match(JSON.stringify(transport.updates[0].card), /超时/);
  assert.deepEqual(await bridge.handleCardAction({ operatorId: 'ou_bruce', value: { kind: 'codemini_approval', approvalId, decision: 'once' } }), { toast: '审批已失效' });
  assert.equal(await bridge.handleCardAction({ operatorId: 'ou_bruce', value: { kind: 'other' } }), undefined);
});

test('no deadlock: approval resolves while the same chat has queued messages; text fallback works', async (t) => {
  const dir = await isolated(t);
  const runner = approvingRunner();
  const { bridge, transport } = setup(t, dir, {}, runner);
  await bridge.handleMessage(group('needs approval'));
  await waitFor(() => transport.cards.length === 1);
  // A follow-up in the same chat queues behind the waiting run...
  const queued = await bridge.handleMessage(group('follow-up'));
  assert.equal(queued.queued, true);
  assert.equal(bridge.status('group:oc_group').queued, 1);
  // ...and a teammate's text approval still gets through immediately.
  const control = await bridge.handleMessage(group('/y', { senderId: 'ou_teammate' }));
  assert.equal(control.control, 'y');
  await waitFor(() => transport.cards.length === 2);
  await bridge.handleMessage(group('/n'));
  await bridge.idle();
  assert.deepEqual(runner.decisions.map((decision) => [decision.outcome, decision.by]), [['once', 'ou_teammate'], ['reject', 'ou_bruce']]);
});

test('/stop while waiting on approval denies it and aborts the run', async (t) => {
  const dir = await isolated(t);
  const runner = approvingRunner();
  const { bridge, transport } = setup(t, dir, {}, runner);
  await bridge.handleMessage(p2p('task'));
  await waitFor(() => transport.cards.length === 1);
  await bridge.handleMessage(p2p('/stop'));
  await bridge.idle();
  assert.equal(runner.decisions[0].outcome, 'stopped');
  assert.ok(transport.texts.some((item) => /拒绝待审批 1 个/.test(item.text)));
});

test('a card that fails to send denies instead of hanging', async (t) => {
  const dir = await isolated(t);
  const runner = approvingRunner();
  const { bridge, transport } = setup(t, dir, {}, runner);
  transport.sendCard = async () => { throw new Error('card api down'); };
  await bridge.handleMessage(p2p('task'));
  await bridge.idle();
  assert.equal(runner.decisions[0].outcome, 'unsent');
  assert.ok(transport.texts.some((item) => /审批卡片发送失败/.test(item.text)));
});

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
  const { bridge, transport } = setup(t, dir, { max_message_chars: 2000 }, runner);
  await bridge.handleMessage(p2p('go'));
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
  assert.equal(defaults.require_mention, true);
  assert.equal(defaults.idle_reset_hours, 24);
  assert.deepEqual(defaults.allow_users, []);
  assert.equal(normalizeFeishuConfig({ approval_mode: 'full_access' }).approval_mode, 'auto');
  assert.equal(normalizeFeishuConfig({ approval_mode: 'full_access', allow_full_access: true }).approval_mode, 'full_access');
  assert.deepEqual(normalizeFeishuConfig({ allow_users: 'ou_a, ou_b' }).allow_users, ['ou_a', 'ou_b']);
});

test('transport loader imports an adapter module by path and checks its shape', async (t) => {
  const dir = await isolated(t);
  const good = path.join(dir, 'good-transport.mjs');
  await fs.writeFile(good, `export function createFeishuTransport(options) {
    return { options, start: async () => {}, stop: async () => {}, sendText: async () => ({}), sendCard: async () => ({}), updateCard: async () => {} };
  }`);
  const loaded = await loadFeishuTransport({ transport: good, transport_options: { appId: 'cli_x' } });
  assert.deepEqual(loaded.options, { appId: 'cli_x' });
  const bad = path.join(dir, 'bad-transport.mjs');
  await fs.writeFile(bad, 'export default () => ({ start() {} });');
  await assert.rejects(loadFeishuTransport({ transport: bad }), /missing: stop, sendText, sendCard, updateCard/);
  await assert.rejects(loadFeishuTransport({ transport: '' }), /feishu\.app_id/);
  await assert.rejects(loadFeishuTransport({ transport: './nope.mjs' }, { cwd: dir }), /Could not load/);
});

test('serve lease admits one process at a time', async (t) => {
  await isolated(t);
  const now = Date.parse('2026-11-30T00:00:00Z');
  assert.equal(acquireFeishuWorker('a', 1, now), true);
  assert.equal(acquireFeishuWorker('b', 2, now + 1000), false);
  assert.equal(feishuWorkerStatus(now + 1000).running, true);
  releaseFeishuWorker('a');
  assert.equal(acquireFeishuWorker('b', 2, now + 2000), true);
});

test('local run path (codemini feishu run) uses the key binding and denies escalations', async (t) => {
  const dir = await isolated(t);
  const runner = approvingRunner();
  const { bridge, transport } = setup(t, dir, {}, runner);
  transport.sendCard = async () => { throw new Error('approval cards need codemini feishu serve'); };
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
  const { bridge, transport } = setup(t, dir, {}, runner, { interactiveApprovals: false });
  const submitted = await bridge.submitLocal({ key: 'p2p:ou_bruce', text: 'do it' });
  const outcome = await submitted.job;
  await bridge.idle();
  assert.equal(transport.cards.length, 0);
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

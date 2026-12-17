import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { RuntimeBridge, serializeSessionMessages } from '../codemini-web/lib/runtime-bridge.js';
import { closeSqliteDatabasesForTests } from '../src/core/sqlite-database.js';
import { loadUiTranscriptFromSqlite } from '../src/core/session-sqlite-store.js';
import { repairSettledTranscriptMessages } from '../codemini-web/shared/transcript-segments.js';
import { userSkillChipBadges } from '../codemini-web/client/src/lib/user-skill-prompt.js';

test('history hides retrieved memories from user bubbles without mutating model history', () => {
  const content = '<retrieved_memory>private recalled context</retrieved_memory>\n\nFind new photos';
  const source = [{ role: 'user', content, model_content: content }];
  const [message] = serializeSessionMessages(source);
  assert.equal(message.content, 'Find new photos');
  assert.equal(message.model_content, content);
  assert.equal(source[0].content, content);
  assert.equal(serializeSessionMessages([{ role: 'assistant', content }])[0].content, content);
});

for (const startedReply of [false, true]) {
  test(`manual abort preserves selected skills and skill reads after reload (reply started: ${startedReply})`, async () => {
    closeSqliteDatabasesForTests();
    const previousGlobalDir = process.env.CODEMINI_GLOBAL_DIR;
    const globalDir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-abort-skills-'));
    process.env.CODEMINI_GLOBAL_DIR = globalDir;
    const sessionId = 'skills-before-abort';
    const ready = Promise.withResolvers();
    const runtime = {
      getCurrentSessionId: () => sessionId,
      getRuntimeState: () => ({ sessionId }),
      getLastSystemPrompt: () => '',
      setRequestToolApproval() {},
      setRequestUserInput() {},
      setOnTitleUpdate() {},
      setOnTitleStatus() {},
      submitMessage(_message, onEvent) {
        onEvent({ type: 'skill:start', name: 'diagnosing-bugs' });
        onEvent({ type: 'skill:end', name: 'diagnosing-bugs' });
        if (startedReply) {
          onEvent({ type: 'step:start', step: 1 });
          onEvent({ type: 'assistant:start' });
          onEvent({ type: 'assistant:reasoning_delta', text: 'checking' });
        }
        ready.resolve();
        return new Promise(() => {});
      },
      abort() { return true; },
    };
    const bridge = new RuntimeBridge(runtime, { sessionId });
    let restoredBridge;
    try {
      bridge.handleSubmitMessage({ text: 'debug', skillNames: ['diagnosing-bugs'] });
      await ready.promise;
      await bridge.handleAbort();
      await bridge.dispose();
      restoredBridge = new RuntimeBridge(runtime, { sessionId });
      for (const id of [sessionId]) {
        const restored = repairSettledTranscriptMessages(loadUiTranscriptFromSqlite(id));
        assert.deepEqual(userSkillChipBadges(restored[0].skillBadges), [
          { name: 'diagnosing-bugs', status: 'selected' },
        ]);
        const reads = restored.flatMap((message) => message.segments || [])
          .filter((segment) => segment.type === 'skill');
        assert.equal(reads.length, 1);
        assert.equal(reads[0].name, 'diagnosing-bugs');
        assert.equal(reads[0].status, 'done');
      }
      const reloaded = repairSettledTranscriptMessages(await restoredBridge.getUiMessages());
      assert.deepEqual(userSkillChipBadges(reloaded[0].skillBadges), [
        { name: 'diagnosing-bugs', status: 'selected' },
      ]);
      assert.equal(reloaded[1].segments.filter((segment) => segment.type === 'skill').length, 1);
    } finally {
      await restoredBridge?.dispose();
      await bridge.dispose();
      closeSqliteDatabasesForTests();
      if (previousGlobalDir === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
      else process.env.CODEMINI_GLOBAL_DIR = previousGlobalDir;
      await fs.rm(globalDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
    }
  });
}

test('runtime-only model context is replayed to the model but hidden from fallback UI history', () => {
  assert.deepEqual(serializeSessionMessages([
    { role: 'user', content: 'visible' },
    { role: 'user', content: 'internal', model_context: true },
    { role: 'assistant', content: 'done' },
  ]).map((message) => message.content), ['visible', 'done']);
});

test('network failure removes its empty placeholder from live and persisted UI history', async () => {
  closeSqliteDatabasesForTests();
  const previousGlobalDir = process.env.CODEMINI_GLOBAL_DIR;
  const globalDir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-network-error-ui-'));
  process.env.CODEMINI_GLOBAL_DIR = globalDir;
  const sessionId = 'network-error-session';
  const done = Promise.withResolvers();
  const runtime = {
    getCurrentSessionId: () => sessionId,
    getRuntimeState: () => ({ sessionId }),
    getLastSystemPrompt: () => '',
    setRequestToolApproval() {},
    setRequestUserInput() {},
    setOnTitleUpdate() {},
    setOnTitleStatus() {},
    async submit(_line, onEvent) {
      onEvent({ type: 'assistant:start', messageId: 'empty-reply' });
      onEvent({ type: 'step:start', step: 1 });
      throw new Error('fetch failed');
    },
  };
  const bridge = new RuntimeBridge(runtime, {
    sessionId,
    onEvent(event) { if (event.type === 'submit:done') done.resolve(); },
  });
  try {
    bridge.handleSubmit('question');
    await done.promise;
    const live = await bridge.getUiMessages();
    assert.deepEqual(live.map((message) => message.role), ['you', 'error']);
    assert.equal(live[1].text, 'Failed: fetch failed');
    await bridge.dispose();
    assert.deepEqual(loadUiTranscriptFromSqlite(sessionId).map((message) => message.role), ['you', 'error']);
  } finally {
    await bridge.dispose();
    closeSqliteDatabasesForTests();
    if (previousGlobalDir === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previousGlobalDir;
    await fs.rm(globalDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  }
});

test('manual abort keeps the settled partial reply in the same session UI transcript', async () => {
  closeSqliteDatabasesForTests();
  const previousGlobalDir = process.env.CODEMINI_GLOBAL_DIR;
  const globalDir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-abort-ui-'));
  process.env.CODEMINI_GLOBAL_DIR = globalDir;
  const sessionId = 'session-stopped-in-place';
  const published = [];
  let settle;
  const runtime = {
    getCurrentSessionId: () => sessionId,
    getRuntimeState: () => ({ sessionId }),
    getLastSystemPrompt: () => '',
    setRequestToolApproval() {},
    setRequestUserInput() {},
    setOnTitleUpdate() {},
    setOnTitleStatus() {},
    submit(_line, onEvent) {
      onEvent({ type: 'assistant:start', messageId: 'reply-1' });
      onEvent({ type: 'assistant:delta', messageId: 'reply-1', text: 'already visible' });
      return new Promise((resolve) => { settle = resolve; });
    },
    abort() {
      settle?.({ type: 'assistant', aborted: true, text: '' });
      return true;
    },
  };

  const bridge = new RuntimeBridge(runtime, { sessionId, onEvent: (event) => published.push(event) });
  try {
    assert.deepEqual(bridge.handleSubmit('question'), { accepted: true });
    assert.equal(await bridge.handleAbort(), true);
    assert.equal(bridge.getSessionId(), sessionId);
    await bridge.dispose();

    assert.ok(!published.some((event) => event.type === 'session:forked'));
    const stored = loadUiTranscriptFromSqlite(sessionId);
    assert.equal(stored.length, 2);
    assert.equal(stored[0].role, 'you');
    assert.equal(stored[1].manualAborted, true);
    assert.equal(stored[1].segments[0].text, 'already visible');
    assert.equal(stored[1].segments[0].isStreaming, false);
  } finally {
    await bridge.dispose();
    closeSqliteDatabasesForTests();
    if (previousGlobalDir === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previousGlobalDir;
    await fs.rm(globalDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  }
});

function unwindingRuntime(sessionId) {
  // A runtime whose stopped turn keeps isTurnActive() true until `finish()`,
  // like the real runtime while it unwinds a stopped request.
  const calls = [];
  let active = 0;
  let finishFirst;
  return {
    calls,
    finish: () => finishFirst?.(),
    getCurrentSessionId: () => sessionId,
    getRuntimeState: () => ({ sessionId }),
    getLastSystemPrompt: () => '',
    setRequestToolApproval() {},
    setRequestUserInput() {},
    setOnTitleUpdate() {},
    setOnTitleStatus() {},
    isTurnActive: () => active > 0,
    abort: () => active > 0,
    async submitMessage(message, onEvent) {
      calls.push({ text: message.text, activeAtStart: active });
      active += 1;
      try {
        if (calls.length === 1) {
          await new Promise((resolve) => { finishFirst = resolve; });
          return { type: 'assistant', aborted: true, text: '' };
        }
        onEvent({ type: 'assistant:start', messageId: `reply-${calls.length}` });
        onEvent({ type: 'assistant:response', messageId: `reply-${calls.length}`, text: `reply:${message.text}` });
        return { type: 'assistant', text: `reply:${message.text}` };
      } finally {
        active -= 1;
      }
    },
  };
}

async function withBridgeDir(task) {
  closeSqliteDatabasesForTests();
  const previousGlobalDir = process.env.CODEMINI_GLOBAL_DIR;
  const globalDir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-stop-send-'));
  process.env.CODEMINI_GLOBAL_DIR = globalDir;
  try {
    return await task();
  } finally {
    closeSqliteDatabasesForTests();
    if (previousGlobalDir === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previousGlobalDir;
    await fs.rm(globalDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  }
}

test('a prompt sent while the stopped turn unwinds waits for it and then runs', async () => {
  await withBridgeDir(async () => {
    const runtime = unwindingRuntime('stop-send');
    const events = [];
    const bridge = new RuntimeBridge(runtime, { sessionId: 'stop-send', onEvent: (event) => events.push(event) });
    try {
      assert.equal(bridge.handleSubmitMessage({ text: 'first', messageId: 'u1' }).accepted, true);
      await new Promise((resolve) => setTimeout(resolve, 0));
      await bridge.handleAbort();
      assert.equal(runtime.isTurnActive(), true, 'runtime is still unwinding the stopped turn');

      const second = bridge.handleSubmitMessage({ text: 'second', messageId: 'u2' });
      assert.equal(second.accepted, true);
      assert.ok(!events.some((event) => event.type === 'submit:rejected'));
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(runtime.calls.length, 1, 'the follow-up waits for the unwind');

      runtime.finish();
      const deadline = Date.now() + 2000;
      while (!events.some((event) => event.type === 'submit:done' && event.result?.text === 'reply:second')) {
        assert.ok(Date.now() < deadline, 'follow-up finished');
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      assert.deepEqual(runtime.calls.map((call) => [call.text, call.activeAtStart]), [['first', 0], ['second', 0]]);
      const ui = await bridge.getUiMessages();
      assert.deepEqual(ui.filter((message) => message.role === 'you').map((message) => message.text), ['first', 'second']);
    } finally {
      await bridge.dispose();
    }
  });
});

test('stopping a follow-up that is still waiting releases it without running it', async () => {
  await withBridgeDir(async () => {
    const runtime = unwindingRuntime('stop-twice');
    const bridge = new RuntimeBridge(runtime, { sessionId: 'stop-twice' });
    try {
      bridge.handleSubmitMessage({ text: 'first', messageId: 'u1' });
      await new Promise((resolve) => setTimeout(resolve, 0));
      await bridge.handleAbort();
      assert.equal(bridge.handleSubmitMessage({ text: 'second', messageId: 'u2' }).accepted, true);
      await bridge.handleAbort();
      runtime.finish();
      await new Promise((resolve) => setTimeout(resolve, 30));
      assert.deepEqual(runtime.calls.map((call) => call.text), ['first']);
      assert.equal(bridge.isBusy(), false);
      assert.equal(bridge.handleSubmitMessage({ text: 'third', messageId: 'u3' }).accepted, true);
      await new Promise((resolve) => setTimeout(resolve, 30));
      assert.deepEqual(runtime.calls.map((call) => call.text), ['first', 'third']);
    } finally {
      await bridge.dispose();
    }
  });
});

test('a prompt sent during a live turn is rejected with BUSY instead of being dropped', async () => {
  await withBridgeDir(async () => {
    const runtime = unwindingRuntime('busy');
    const events = [];
    const bridge = new RuntimeBridge(runtime, { sessionId: 'busy', onEvent: (event) => events.push(event) });
    try {
      bridge.handleSubmitMessage({ text: 'first', messageId: 'u1' });
      await new Promise((resolve) => setTimeout(resolve, 0));
      const second = bridge.handleSubmitMessage({ text: 'second', messageId: 'u2' });
      assert.equal(second.accepted, false);
      assert.equal(second.code, 'BUSY');
      const rejected = events.find((event) => event.type === 'submit:rejected');
      assert.equal(rejected?.messageId, 'u2');
      assert.equal(rejected?.sessionId, 'busy');
      assert.deepEqual(runtime.calls.map((call) => call.text), ['first']);
    } finally {
      runtime.finish();
      await bridge.dispose();
    }
  });
});

test('live web events and reopened SQLite transcript preserve each delegation outcome and its checklist', async () => {
  const previousGlobalDir = process.env.CODEMINI_GLOBAL_DIR;
  const globalDir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-delegation-status-'));
  process.env.CODEMINI_GLOBAL_DIR = globalDir;
  const sessionId = 'delegation-status';
  const done = Promise.withResolvers();
  let client = { sessionMessagesById: {} };
  const { reduceSessionTranscriptEvent } = await import('../codemini-web/client/src/lib/session-state.js');
  const { findCreatePlanCard, planCardPresentation, settleCompletedPlanToolCards } = await import('../codemini-web/client/src/lib/plan-ui-state.js');
  const { getTodoToolItems } = await import('../codemini-web/client/src/lib/tool-card-display.js');
  const tasks = Array.from({ length: 5 }, (_, index) => ({
    content: `Check item ${index + 1}`, status: index < 2 ? 'completed' : 'pending',
  }));
  const runtime = {
    getCurrentSessionId: () => sessionId,
    getRuntimeState: () => ({ sessionId }),
    getLastSystemPrompt: () => '',
    setRequestToolApproval() {},
    setRequestUserInput() {},
    setOnTitleUpdate() {},
    setOnTitleStatus() {},
    async submit(_line, emit) {
      emit({ type: 'assistant:start' });
      for (const [id, name] of [['sub', 'run_subagent'], ['fork', 'fork_task']]) {
        emit({ type: 'tool:start', id, name, arguments: JSON.stringify({ name: id, tasks }) });
        emit({ type: 'plan:step_start', toolCallId: id, step: 1, total: 1, status: 'running' });
      }
      emit({ type: 'plan:step_done', toolCallId: 'sub', step: 1, total: 1, status: 'done' });
      emit({ type: 'tool:end', id: 'sub', name: 'run_subagent' });
      // Runtime result metadata also covers a missing plan:step_done (e.g. reconnect).
      const resultMeta = { status: 'incomplete', stopReason: 'max_steps' };
      emit({ type: 'tool:end', id: 'fork', name: 'fork_task', resultMeta });
      emit({ type: 'tool:result', id: 'fork', name: 'fork_task', content: 'Partial branch result', resultMeta });
      return { type: 'assistant', text: 'Parent replied' };
    },
  };
  const bridge = new RuntimeBridge(runtime, {
    sessionId,
    onEvent(event) {
      client = reduceSessionTranscriptEvent(client, { ...event, sessionId });
      if (event.type === 'submit:done') done.resolve();
    },
  });
  let restoredBridge;
  try {
    bridge.handleSubmit('Review two branches');
    await done.promise;
    await bridge.dispose();
    restoredBridge = new RuntimeBridge(runtime, { sessionId });
    for (const messages of [
      client.sessionMessagesById[sessionId],
      await restoredBridge.getUiMessages(),
    ]) {
      const restored = settleCompletedPlanToolCards(repairSettledTranscriptMessages(messages));
      const getCard = (id) => restored.map((message) => findCreatePlanCard(message, id)).find(Boolean);
      const sub = getCard('sub');
      const fork = getCard('fork');
      for (const card of [sub, fork]) {
        assert.deepEqual(getTodoToolItems(card.arguments, {}).map((todo) => todo.status), tasks.map((todo) => todo.status));
      }
      assert.equal(planCardPresentation(sub, { todoCompleted: 2, todoTotal: 5 }).phase, 'returned');
      assert.deepEqual(planCardPresentation(fork), { phase: 'incomplete', stopReason: 'max_steps' });
      assert.equal(fork.resultMeta.stopReason, 'max_steps');
    }
  } finally {
    await restoredBridge?.dispose();
    closeSqliteDatabasesForTests();
    if (previousGlobalDir === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previousGlobalDir;
    await fs.rm(globalDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  }
});

test('Web persists each live delegated tool only inside its owning step', async t => {
  const sessionId = 'delegation-stream-fixture';
  const previousDir = process.env.CODEMINI_GLOBAL_DIR;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-delegation-owned-'));
  process.env.CODEMINI_GLOBAL_DIR = dir;
  const hold = Promise.withResolvers();
  const ready = Promise.withResolvers();
  const done = Promise.withResolvers();
  const runtime = {
    getCurrentSessionId: () => sessionId,
    getRuntimeState: () => ({ sessionId }),
    setRequestToolApproval() {},
    async submitMessage(_message, send) {
      send({ type: 'assistant:start' });
      for (const [id, name] of [['worker', 'run_subagent'], ['branch', 'fork_task']]) {
        send({ type: 'tool:start', id, name, arguments: { prompt: id } });
        send({ type: 'plan:step_start', toolCallId: id, step: 1, role: id, status: 'running' });
      }
      for (const [id, parentToolCallId] of [['read-child', 'worker'], ['read-fork', 'branch'], ['orphan', 'missing']]) {
        for (const type of ['tool:start', 'tool:end']) {
          send({ type, name: 'read', id, parentToolCallId, arguments: { path: id } });
        }
      }
      ready.resolve();
      await hold.promise;
      return { type: 'assistant', text: 'fixture' };
    },
  };
  const bridge = new RuntimeBridge(runtime, {
    onLifecycle(event) { if (event.status === 'completed') done.resolve(); },
  });
  t.after(async () => {
    hold.resolve();
    await done.promise;
    await bridge.dispose();
    closeSqliteDatabasesForTests();
    if (previousDir === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previousDir;
    await fs.rm(dir, { recursive: true, force: true });
  });
  assert.equal(bridge.handleSubmitMessage({ text: 'Check files' }).accepted, true);
  await ready.promise;
  const getCards = (segments = []) => segments
    .filter(segment => segment.type === 'tools').flatMap(segment => segment.cards);
  const check = (messages) => {
    const cards = messages.flatMap(message => getCards(message.segments));
    assert.deepEqual(cards.map(card => card.id), ['worker', 'branch']);
    assert.deepEqual(cards.map(card => getCards(card.planRun.steps[0].segments).map(tool => [tool.id, tool.status])),
      [[['read-child', 'done']], [['read-fork', 'done']]]);
  };
  check(await bridge.getUiMessages());
  await bridge.flushUiTranscript();
  check(loadUiTranscriptFromSqlite(sessionId));
});

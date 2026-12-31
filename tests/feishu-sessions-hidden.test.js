import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { closeSqliteDatabasesForTests } from '../src/core/sqlite-database.js';
import { createSession, saveSession, loadSession, listSessions, deleteSession } from '../src/core/session-store.js';
import { createFeishuBridge } from '../src/core/feishu/bridge.js';
import { normalizeFeishuConfig } from '../src/core/feishu/config.js';
import { listFeishuSessions, getFeishuBinding } from '../src/core/feishu/store.js';
import { getSessionSidebarSnapshot, searchSessionSidebar } from '../codemini-web/lib/session-pages.js';
import { reviewSessionMemory, scheduleMemoryReviewBacklog } from '../src/core/memory-session-review.js';
import { getRuntimeMemoryEngine, kickMemoryWorker } from '../src/core/memory/runtime.js';
import { closeRuntimeMemoryEngines } from '../src/core/memory/index.js';

async function isolated(t) {
  closeSqliteDatabasesForTests();
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'feishu-hidden-'));
  process.env.CODEMINI_GLOBAL_DIR = directory;
  t.after(async () => {
    closeRuntimeMemoryEngines();
    closeSqliteDatabasesForTests();
    if (previous === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous;
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 8 });
  });
  const project = path.join(directory, 'repo');
  await fs.mkdir(project);
  return { directory, project };
}

async function userSession(projectDir, text) {
  const session = await createSession(projectDir);
  session.title = text;
  session.messages.push({ role: 'user', content: text });
  await saveSession(session);
  return session;
}

/** Runner that writes a real turn into the session, as the runtime would. */
function writingRunner() {
  return {
    async run({ session, text }) {
      session.title = `feishu: ${text}`;
      session.messages.push({ role: 'user', content: text }, { role: 'assistant', content: `done ${text}` });
      await saveSession(session);
      return { type: 'assistant', text: `done ${text}` };
    },
  };
}

async function feishuRun(t, project, key, text, { now = () => Date.now() } = {}) {
  const feishu = normalizeFeishuConfig({}, { projectDir: project });
  const bridge = createFeishuBridge({ reply: async () => {}, feishu, runner: writingRunner(), now, log: { warn() {}, error() {} } });
  t.after(() => bridge.stop({ graceMs: 0 }));
  const submitted = await bridge.submitLocal({ key, text });
  await submitted.job;
  await bridge.idle();
  return getFeishuBinding(key).sessionId;
}

const ids = (list) => list.map((entry) => entry.id).sort();

test('a Feishu run stays out of the sidebar, its search, the TUI history and project lookups', async (t) => {
  const { project } = await isolated(t);
  const mine = await userSession(project, 'my own refactor');
  const feishuId = await feishuRun(t, project, 'p2p:ou_bruce', 'refactor from feishu');

  assert.deepEqual(ids(getSessionSidebarSnapshot([project]).sessions), [mine.id]);
  assert.deepEqual(ids(searchSessionSidebar({ active: [project], query: 'refactor' }).sessions), [mine.id]);
  // TUI history and findPreferredSessionForProject both read listSessions().
  assert.deepEqual(ids(await listSessions(30)), [mine.id]);
  assert.deepEqual(ids(await listSessions(500, { includeEmpty: true })), [mine.id]);
  assert.deepEqual(ids(await listSessions(500, { includeEmpty: true, includeFeishu: true })), [feishuId, mine.id].sort());

  const all = listFeishuSessions();
  assert.equal(all.length, 1);
  assert.equal(all[0].sessionId, feishuId);
  assert.equal(all[0].key, 'p2p:ou_bruce');
  assert.equal(all[0].current, true);
  assert.equal(all[0].messageCount, 2);
});

test('a project with only Feishu sessions gets no sidebar group of its own', async (t) => {
  const { directory } = await isolated(t);
  const other = path.join(directory, 'bot-only');
  await fs.mkdir(other);
  await feishuRun(t, other, 'group:oc_x', 'hello');
  assert.deepEqual(getSessionSidebarSnapshot([]).sessions, []);
  assert.deepEqual(await listSessions(30), []);
});

test('sessions rotated away by /new stay hidden and show up in --all as not current', async (t) => {
  const { project } = await isolated(t);
  const first = await feishuRun(t, project, 'p2p:ou_bruce', 'first');
  await feishuRun(t, project, 'p2p:ou_bruce', '/new');
  const second = await feishuRun(t, project, 'p2p:ou_bruce', 'second');
  assert.notEqual(first, second);
  assert.deepEqual(await listSessions(30, { includeEmpty: true }), []);
  const all = listFeishuSessions();
  assert.deepEqual(all.map((entry) => entry.sessionId).sort(), [first, second].sort());
  assert.equal(all.find((entry) => entry.sessionId === first).current, false);
  assert.equal(all.find((entry) => entry.sessionId === second).current, true);
});

test('bindings from before the upgrade are backfilled when the database opens', async (t) => {
  const { directory, project } = await isolated(t);
  const mine = await userSession(project, 'mine');
  const old = await userSession(project, 'old feishu session');
  closeSqliteDatabasesForTests();
  // Simulate a database written by 0.13.0: a binding, but no feishu_sessions table.
  const raw = new DatabaseSync(path.join(directory, 'codemini.sqlite'));
  const version = raw.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get().value;
  raw.exec('DROP TABLE feishu_sessions');
  raw.prepare(`INSERT INTO feishu_bindings (key, session_id, project_dir, chat_id, last_active_at, created_at, updated_at)
    VALUES ('group:oc_old', ?, ?, '', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')`)
    .run(old.id, project);
  raw.close();

  assert.deepEqual(ids(getSessionSidebarSnapshot([project]).sessions), [mine.id]);
  assert.deepEqual(ids(await listSessions(30)), [mine.id]);
  assert.deepEqual(listFeishuSessions().map((entry) => [entry.sessionId, entry.key, entry.current]), [[old.id, 'group:oc_old', true]]);
  closeSqliteDatabasesForTests();
  const check = new DatabaseSync(path.join(directory, 'codemini.sqlite'));
  assert.equal(check.prepare("SELECT value FROM schema_meta WHERE key='schema_version'").get().value, version, 'schema version unchanged');
  check.close();
});

test('deleting a Feishu session forgets it', async (t) => {
  const { project } = await isolated(t);
  const feishuId = await feishuRun(t, project, 'p2p:ou_bruce', 'temp');
  await deleteSession(feishuId);
  assert.deepEqual(listFeishuSessions(), []);
});

test('hidden Feishu sessions respect the same memory review switches as ordinary sessions', async (t) => {
  const { project } = await isolated(t);
  const feishuId = await feishuRun(t, project, 'p2p:ou_bruce', 'remember that I like tabs');
  const config = { memory: { enabled: true, writeback: { enabled: true }, background_review: { enabled: true } } };
  for (const memory of [{ enabled: false }, { writeback: { enabled: false } }, { background_review: { enabled: false } }]) {
    assert.deepEqual(await reviewSessionMemory({ sessionId: feishuId, config: { memory } }), { skipped: true, reason: 'disabled' });
  }
  const mine = await userSession(project, 'short');
  assert.equal((await reviewSessionMemory({ sessionId: mine.id, config })).reason, 'insufficient-conversation');
});

test('startup review finds hidden sessions after reopening and excludes historical summary text', async (t) => {
  const { project } = await isolated(t);
  const id = await feishuRun(t, project, 'group:oc_test', 'Use FalconBuild for this repository.');
  const session = await loadSession(id);
  session.messages[0].content = '<previous-session-summary>\nOldSummaryMarker\n</previous-session-summary>\n\n' + session.messages[0].content;
  await saveSession(session, { preserveUpdatedAt: new Date(Date.now() - 60000).toISOString() });
  closeSqliteDatabasesForTests();
  const config = {
    sdk: { provider: 'openai-compatible' },
    gateway: { base_url: 'http://127.0.0.1:9/v1', api_key: 'fixture-key', max_retries: 0 },
    model: { name: 'fixture' },
    memory: {
      enabled: true, sqlite: { llm_reflection: false, llm_reconcile: false, llm_index_aliases: false },
      background_review: { enabled: true, on_start: true, idle_delay_ms: 0 },
    },
  };
  let prompt = '';
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    prompt = JSON.parse(init.body).messages.at(-1).content;
    return Response.json({ choices: [{ message: { content: '{"candidates":[]}' } }] });
  });
  assert.deepEqual(await listSessions(10), []);
  assert.equal(scheduleMemoryReviewBacklog({ config }), true);
  await t.waitFor(() => assert.match(prompt, /FalconBuild/), { timeout: 5000 });
  assert.doesNotMatch(prompt, /OldSummaryMarker/);
  const engine = getRuntimeMemoryEngine({ config, workspaceRoot: project });
  await kickMemoryWorker(engine, { keepAlive: true });
  assert.equal(engine.access.sessionSearch('FalconBuild', { scopes: [engine.scopes.project] }).length, 1);
  assert.deepEqual(await listSessions(10), []);
});

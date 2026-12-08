import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { CHAT_ACTIONS, validateChatAction } from '../src/core/chat-action-dispatcher.js';
import { closeSqliteDatabasesForTests } from '../src/core/sqlite-database.js';
import { closeRuntimeMemoryEngines } from '../src/core/memory/index.js';
import { getRuntimeMemoryEngine, runSqliteDream } from '../src/core/memory/runtime.js';

const SQLITE = { memory: { enabled: true, sqlite: { auto_migrate: false } } };
const read = (rel) => fs.readFile(new URL(`../${rel}`, import.meta.url), 'utf8');

async function withHome(t) {
  closeSqliteDatabasesForTests();
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-noinbox-'));
  const project = path.join(home, 'repo');
  await fs.mkdir(project, { recursive: true });
  process.env.CODEMINI_GLOBAL_DIR = path.join(home, 'global');
  t.after(async () => {
    closeRuntimeMemoryEngines();
    closeSqliteDatabasesForTests();
    if (previous === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous;
    await fs.rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  });
  return { project };
}

test('Memory dialog has no Inbox tab, badge, or inbox API calls', async () => {
  const dialog = await read('codemini-web/client/src/components/MemoryDialog.jsx');
  assert.doesNotMatch(dialog, /inbox/i);
  assert.doesNotMatch(dialog, /TabsTrigger/);
  assert.match(dialog, /api\.fetchMemories/);
  const api = await read('codemini-web/client/src/hooks/use-api.js');
  assert.doesNotMatch(api, /fetchInbox|discardInboxEntry|runInboxDream|api\/memory\/inbox/);
});

test('web server no longer serves /api/memory/inbox*', async () => {
  const server = await read('codemini-web/server.js');
  assert.doesNotMatch(server, /api\/memory\/inbox/);
  assert.doesNotMatch(server, /listInboxForProjectDirs|runDreamConsolidation/);
});

test('TUI and chat actions have no inbox command; Dream copy no longer talks about an inbox', async () => {
  const app = await read('src/tui/opencode-chat-app.js');
  assert.doesNotMatch(app, /name:\s*'inbox'/);
  assert.match(app, /name:\s*'dream'/);
  const copy = await read('src/tui/copy.js');
  assert.doesNotMatch(copy, /^\s+inbox:/m);
  assert.equal(CHAT_ACTIONS.INBOX, undefined);
  assert.throws(() => validateChatAction({ name: 'inbox' }), /Unknown chat action/);
  for (const lang of ['en', 'zh']) {
    const strings = await read(`codemini-web/client/i18n/${lang}.js`);
    for (const key of ['dreamGeneratingDescription', 'dreamStepScreen', 'dreamCompleteDetail']) {
      const line = strings.split('\n').find((row) => row.includes(`${key}:`)) || '';
      assert.ok(line, `${lang}.${key} exists`);
      assert.doesNotMatch(line, /inbox/i, `${lang}.${key}`);
    }
    assert.doesNotMatch(strings, /memoryInboxTab|organizeInbox|noInboxEntries/);
  }
});

test('manual Dream runs the sqlite worker and reports promotions/archives/maintenance', async (t) => {
  const { project } = await withHome(t);
  const complete = async (request) => {
    if (/reconcile/i.test(request.messages[0].content)) {
      return { text: JSON.stringify({ merges: [{ keep: 'm1', drop: ['m2'], content: 'The user prefers answers that lead with the conclusion.' }], supersedes: [], conflicts: [] }) };
    }
    return { text: '{"candidates":[]}' };
  };
  const engine = getRuntimeMemoryEngine({ config: SQLITE, workspaceRoot: project, complete });
  engine.writer.save({ scope: engine.scopes.user, content: 'The user wants the conclusion first.' });
  engine.writer.save({ scope: engine.scopes.user, content: 'Lead every answer with the conclusion.' });
  const report = await runSqliteDream({ config: SQLITE, workspaceRoot: project, complete });
  assert.equal(report.ok, true);
  assert.ok(report.jobs.reconcile >= 1, 'reconcile ran');
  assert.equal(report.archives.length, 1, 'the duplicate is reported as archived');
  for (const key of ['promotions', 'rejections', 'archives', 'maintenance']) assert.ok(Array.isArray(report[key]), key);
  assert.match(report.message, /1 archived/);
});

test('manual Dream is a no-op when memory is disabled', async (t) => {
  const { project } = await withHome(t);
  const report = await runSqliteDream({ config: { memory: { enabled: false } }, workspaceRoot: project });
  assert.equal(report.skipped, true);
  assert.deepEqual(report.archives, []);
});

test('manual Dream keeps a headless process alive until the worker finishes', async (t) => {
  const { project } = await withHome(t);
  const { spawnSync } = await import('node:child_process');
  const script = `
    const { runSqliteDream } = await import(${JSON.stringify(new URL('../src/core/memory/runtime.js', import.meta.url).href)});
    const report = await runSqliteDream({ config: { memory: { enabled: true, sqlite: { auto_migrate: false } } }, workspaceRoot: ${JSON.stringify(project)},
      complete: async () => ({ text: '{"candidates":[],"merges":[],"supersedes":[],"conflicts":[]}' }) });
    console.log(JSON.stringify({ ok: report.ok }));`;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script],
    { env: { ...process.env, CODEMINI_GLOBAL_DIR: process.env.CODEMINI_GLOBAL_DIR }, encoding: 'utf8', timeout: 20000 });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /"ok":true/);
});

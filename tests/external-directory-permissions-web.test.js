import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createChatRuntime, updateRuntimeSavedPermission } from '../src/core/chat-runtime.js';
import { loadConfig } from '../src/core/config-store.js';
import { createSession } from '../src/core/session-store.js';
import { closeSqliteDatabasesForTests } from '../src/core/sqlite-database.js';
import { appendSavedPermissions, externalDirectoryGrantRules, listExternalDirectoryGrants, loadSavedPermissions, removeSavedPermission } from '../src/core/permission/saved.js';

test('external directory grants follow the selected session project and synchronize live runtimes', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-external-grants-'));
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  process.env.CODEMINI_GLOBAL_DIR = dir;
  const runtimes = [];
  let web;
  t.after(async () => {
    if (web && web.exitCode === null && web.signalCode === null) {
      const exited = once(web, 'exit');
      web.kill();
      await exited;
    }
    await Promise.all(runtimes.map((runtime) => runtime.dispose()));
    closeSqliteDatabasesForTests();
    if (previous === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  });
  const [project, sibling, external] = ['project', 'sibling', 'external'].map((name) => path.join(dir, name));
  await Promise.all([project, sibling, external].map((target) => fs.mkdir(target)));
  const first = await createSession(project);
  const second = await createSession(sibling);
  const config = await loadConfig();
  for (const session of [first, await createSession(project)]) {
    runtimes.push(await createChatRuntime({ config, session, systemPrompt: 'test' }));
  }
  const [rule] = externalDirectoryGrantRules(external);
  assert.equal(updateRuntimeSavedPermission(project, rule, true), true);
  await runtimes.shift().dispose();
  assert.equal(updateRuntimeSavedPermission(project, rule, false), true);

  const reservation = createServer();
  await new Promise((resolve) => reservation.listen(0, '127.0.0.1', resolve));
  const { port } = reservation.address();
  await new Promise((resolve) => reservation.close(resolve));
  web = fork(new URL('../codemini-web/server.js', import.meta.url), ['--port', String(port), '--no-open'], {
    cwd: sibling, env: process.env, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const started = await Promise.race([
    once(web, 'message', { signal: AbortSignal.timeout(15000) }).then(([message]) => message),
    once(web, 'exit').then(([code]) => { throw new Error('Web server exited with code ' + code); }),
  ]);
  const token = (await fs.readFile(started.tokenPath, 'utf8')).trim();
  const origin = `http://127.0.0.1:${port}`;
  const routes = '/api/permissions/external-directories';
  assert.equal((await fetch(origin + routes)).status, 401);
  const login = await fetch(origin + '/auth', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const request = async (sessionId, method = 'GET', target) => {
    const query = method === 'GET' && sessionId ? '?' + new URLSearchParams({ sessionId }) : '';
    const response = await fetch(origin + routes + query, {
      method, headers: { cookie, origin, 'content-type': 'application/json' },
      ...(method === 'GET' ? {} : { body: JSON.stringify({ sessionId, path: target }) }),
    });
    return { status: response.status, body: await response.json() };
  };
  assert.equal((await request()).status, 400);
  assert.equal((await request('missing-session')).status, 404);
  assert.equal((await request(first.id, 'POST', 'invalid')).status, 400);
  const added = await request(first.id, 'POST', external);
  assert.equal(added.status, 200);
  assert.equal(added.body.projectDir, project);
  assert.deepEqual(added.body.paths.map((item) => item.path), [external]);
  assert.deepEqual((await request(second.id)).body.paths, []);
  assert.equal((await loadSavedPermissions(project)).length, 2);
  assert.equal((await request(first.id, 'DELETE', external)).body.removed, true);
  assert.deepEqual(await loadSavedPermissions(project), []);
  assert.equal((await request(first.id, 'DELETE', external)).body.removed, false);
});

test('external directory grants: list groups the X + X/* pair, delete removes one rule', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-ext-grants-'));
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  process.env.CODEMINI_GLOBAL_DIR = root;
  try {
    const project = path.join(root, 'project');
    await fs.mkdir(project);
    assert.deepEqual(externalDirectoryGrantRules('D:\\apache-maven-3.8.3\\bin\\'), [
      { action: 'external_directory', resource: 'D:\\apache-maven-3.8.3\\bin', effect: 'allow' },
      { action: 'external_directory', resource: 'D:/apache-maven-3.8.3/bin/*', effect: 'allow' },
    ]);
    await appendSavedPermissions(project, [
      ...externalDirectoryGrantRules('/opt/tools'),
      ...externalDirectoryGrantRules('D:\\maven\\bin'),
      { action: 'shell', resource: 'git status', effect: 'allow' },
    ]);
    const listed = await listExternalDirectoryGrants(project);
    assert.deepEqual(listed.paths.map((item) => item.path), ['/opt/tools', 'D:\\maven\\bin']);
    assert.equal(listed.otherSavedGrants, 1);
    assert.equal(await removeSavedPermission(project, { action: 'external_directory', resource: '/opt/tools' }), true);
    assert.equal(await removeSavedPermission(project, { action: 'external_directory', resource: '/opt/tools/*' }), true);
    assert.equal(await removeSavedPermission(project, { action: 'external_directory', resource: '/opt/tools' }), false);
    assert.deepEqual((await listExternalDirectoryGrants(project)).paths.map((item) => item.path), ['D:\\maven\\bin']);
    assert.ok((await loadSavedPermissions(project)).some((rule) => rule.action === 'shell'));
  } finally {
    if (previous === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous;
    await fs.rm(root, { recursive: true, force: true });
  }
});

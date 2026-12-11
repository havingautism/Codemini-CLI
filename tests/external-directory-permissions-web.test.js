import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  appendSavedPermissions,
  externalDirectoryGrantRules,
  listExternalDirectoryGrants,
  loadSavedPermissions,
  removeSavedPermission,
} from '../src/core/permission/saved.js';

async function tempDir(prefix) {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

test('external directory grants: list groups the X + X/* pair, delete removes one rule', async () => {
  const root = await tempDir('codemini-ext-grants-');
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  process.env.CODEMINI_GLOBAL_DIR = root;
  try {
    const project = path.join(root, 'project');
    await fs.mkdir(project);
    assert.deepEqual(externalDirectoryGrantRules('D:\\apache-maven-3.8.3\\bin\\'), [
      { action: 'external_directory', resource: 'D:\\apache-maven-3.8.3\\bin', effect: 'allow' },
      { action: 'external_directory', resource: 'D:\\apache-maven-3.8.3\\bin/*', effect: 'allow' },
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

async function startServer(t, { globalDir, project }) {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, ['codemini-web/server.js', '--port', String(port), '--no-open', '--project', project], {
    cwd: process.cwd(),
    env: { ...process.env, CODEMINI_GLOBAL_DIR: globalDir, BROWSER: 'none' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (chunk) => { log += chunk; });
  child.stderr.on('data', (chunk) => { log += chunk; });
  t.after(() => child.kill('SIGKILL'));
  const deadline = Date.now() + 30000;
  let token = '';
  while (Date.now() < deadline && !token) {
    const names = await fs.readdir(globalDir).catch(() => []);
    const file = names.find((name) => name.startsWith(`web-token-${port}-`));
    if (file) token = (await fs.readFile(path.join(globalDir, file), 'utf8')).trim();
    else await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.ok(token, `server did not start: ${log}`);
  for (;;) {
    try { await fetch(`http://127.0.0.1:${port}/api/config/status`); break; } catch {
      if (Date.now() > deadline) throw new Error(`server not reachable: ${log}`);
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  const call = async (method, body, auth = true) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/permissions/external-directories`, {
      method,
      headers: { 'content-type': 'application/json', ...(auth ? { authorization: `Bearer ${token}` } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, body: await response.json() };
  };
  return { call };
}

test('web API lists, adds and deletes external directory grants for the current project', async (t) => {
  const root = await tempDir('codemini-ext-web-');
  const project = path.join(root, 'project');
  await fs.mkdir(project);
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  process.env.CODEMINI_GLOBAL_DIR = root;
  t.after(async () => {
    if (previous === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous;
    await fs.rm(root, { recursive: true, force: true });
  });
  const { call } = await startServer(t, { globalDir: root, project });

  assert.equal((await call('GET', null, false)).status, 401, 'routes sit behind the web login');

  let result = await call('GET');
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.paths, []);

  assert.equal((await call('POST', { path: 'relative/dir' })).status, 400);
  assert.equal((await call('POST', { path: '' })).status, 400);

  result = await call('POST', { path: '/opt/maven/bin/' });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.paths.map((item) => item.path), ['/opt/maven/bin']);
  const saved = await loadSavedPermissions(project);
  assert.deepEqual(saved.map((rule) => rule.resource).sort(), ['/opt/maven/bin', '/opt/maven/bin/*']);

  result = await call('POST', { path: 'D:\\apache-maven-3.8.3\\bin' });
  assert.deepEqual(result.body.paths.map((item) => item.path).sort(), ['/opt/maven/bin', 'D:\\apache-maven-3.8.3\\bin']);

  result = await call('DELETE', { path: '/opt/maven/bin' });
  assert.equal(result.body.removed, true);
  assert.deepEqual(result.body.paths.map((item) => item.path), ['D:\\apache-maven-3.8.3\\bin']);
  assert.ok(!(await loadSavedPermissions(project)).some((rule) => rule.resource.startsWith('/opt/maven/bin')));

  result = await call('DELETE', { path: '/not/there' });
  assert.equal(result.body.removed, false);
});

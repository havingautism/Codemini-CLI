import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { createSqliteMemoryEngine } from '../src/core/memory/index.js';

test('memory dialog supports family filters, coding detail, and search debounce', async () => {
  const dialog = await fs.readFile('codemini-web/client/src/components/MemoryDialog.jsx', 'utf8');
  const en = await fs.readFile('codemini-web/client/i18n/en.js', 'utf8');
  const zh = await fs.readFile('codemini-web/client/i18n/zh.js', 'utf8');

  assert.match(dialog, /const FAMILIES = \["all", "personal", "repo", "coding", "procedure"\]/);
  assert.match(dialog, /setTimeout\(\(\) => setDebouncedQuery\(query\.trim\(\)\), 200\)/);
  assert.match(dialog, /memoryFamily === "all"/);
  assert.match(dialog, /memory\.recallReason/);
  assert.match(dialog, /evidence\.failed_approach/);
  assert.match(dialog, /evidence\.working_approach/);
  assert.match(dialog, /memoryHits/);
  assert.match(dialog, /memoryWhyRecalled/);
  assert.match(dialog, /role="button"\s+tabIndex=\{0\}\s+onClick=\{\(\) => onSelect\(memory\)\}/);
  assert.match(dialog, /const handleDeleteClick = \(event\) => \{\s*event\.stopPropagation\(\)/);
  assert.match(dialog, /idPrefix=\{`\$\{view\}-family`\}/);

  for (const source of [en, zh]) {
    assert.match(source, /memoryFamilyPersonal:/);
    assert.match(source, /memoryFamilyCoding:/);
    assert.match(source, /memoryWhyRecalled:/);
    assert.match(source, /memoryFailedApproach:/);
    assert.match(source, /memoryWorkingApproach:/);
  }
});

test('Web memory lists, searches and deletes facts in the configured SQLite engine', { timeout: 20000 }, async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-web-memory-'));
  const filePath = path.join(directory, 'memory.sqlite');
  const config = { memory: { engine: 'sqlite', sqlite: { path: filePath, auto_migrate: false } } };
  await fs.writeFile(path.join(directory, 'config.json'), JSON.stringify(config));
  const engine = createSqliteMemoryEngine({ config, filePath, workspaceRoot: directory });
  let web;
  t.after(async () => {
    if (web && web.exitCode === null && web.signalCode === null) {
      const exited = once(web, 'exit');
      web.kill();
      await exited;
    }
    web?.stdout?.destroy();
    web?.stderr?.destroy();
    engine.close();
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  });
  const { factId } = engine.writer.save({ scope: engine.scopes.user, content: 'Prefer juniper summaries.' });
  await engine.worker.drain();

  const reservation = http.createServer();
  await new Promise((resolve) => reservation.listen(0, '127.0.0.1', resolve));
  const port = reservation.address().port;
  await new Promise((resolve) => reservation.close(resolve));
  web = fork(new URL('../codemini-web/server.js', import.meta.url), ['--port', String(port), '--no-open'], {
    cwd: directory, env: { ...process.env, CODEMINI_GLOBAL_DIR: directory }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  let logs = '';
  web.stdout.on('data', (data) => { logs += data; });
  web.stderr.on('data', (data) => { logs += data; });
  const ready = await Promise.race([
    once(web, 'message').then(([message]) => message),
    once(web, 'exit').then(([code]) => { throw new Error(`Web exited with ${code}: ${logs}`); }),
  ]);
  const token = (await fs.readFile(ready.tokenPath, 'utf8')).trim();
  const call = (route, method = 'GET') => fetch(`http://127.0.0.1:${port}/api/memory${route}`, {
    method, headers: { authorization: `Bearer ${token}` },
  });
  const list = async (query) => (await (await call(query)).json()).items;
  assert.deepEqual((await list('?scope=user')).map(({ id }) => id), [factId]);
  assert.deepEqual((await list('?scope=user&q=juniper')).map(({ id }) => id), [factId]);
  assert.equal((await call(`/${factId}?scope=project`, 'DELETE')).status, 404);
  assert.equal((await (await call(`/${factId}?scope=user`, 'DELETE')).json()).removed, true);
  assert.equal(engine.access.read(factId), null);
  assert.deepEqual(await list('?scope=user&q=juniper'), []);
});

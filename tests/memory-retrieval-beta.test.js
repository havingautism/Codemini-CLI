import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { closeSqliteDatabasesForTests } from '../src/core/sqlite-database.js';
import { closeRuntimeMemoryEngines } from '../src/core/memory/index.js';
import { getRuntimeMemoryEngine } from '../src/core/memory/runtime.js';

const SQLITE = { memory: { enabled: true, sqlite: { auto_migrate: false } } };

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

test('retrieval: an inflected question ("validated") finds the stored "validation" fact; reconcile keeps wording', async (t) => {
  const { project } = await withHome(t);
  const engine = getRuntimeMemoryEngine({ config: SQLITE, workspaceRoot: project });
  engine.writer.save({ scope: engine.scopes.project, category: 'decision', content: 'We use zod for input validation and avoid lodash.' });
  engine.writer.save({ scope: engine.scopes.project, category: 'domain', content: 'Tests run with npm test.' });
  await engine.worker.drain();
  const hit = (query) => engine.access.search(query, { k: 5 }).map((row) => row.content);
  assert.ok(hit('How should inputs be validated?').some((c) => /zod/.test(c)));
  assert.ok(hit('which libraries are used for validating input').some((c) => /zod/.test(c)));
  assert.deepEqual(hit('deployment pipeline'), [], 'unrelated words do not match');
  const { buildReconcileMessages } = await import('../src/core/memory/prompts.js');
  const prompt = buildReconcileMessages({ scope: { type: 'user' }, facts: [] })[0].content;
  assert.match(prompt, /own language and key phrases verbatim/);
});

test('system-prompt memory guide tells the model a this-project memory beats a personal one', async () => {
  const { SQLITE_MEMORY_GUIDE } = await import('../src/core/memory/runtime.js');
  assert.match(SQLITE_MEMORY_GUIDE, /\(this project\) memory and a \(personal\) memory disagree, follow the project one/);
  assert.equal(SQLITE_MEMORY_GUIDE, SQLITE_MEMORY_GUIDE.trim(), 'stable bytes: no trailing whitespace');
});

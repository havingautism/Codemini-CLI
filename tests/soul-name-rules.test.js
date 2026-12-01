import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  createSoul,
  deleteSoul,
  getCustomSoulsDir,
  listSouls,
  loadSoulPrompt,
  readSoulContent,
  soulNameProblem,
  updateSoulContent,
} from '../src/core/soul.js';

async function withGlobalDir(t) {
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-soul-names-'));
  process.env.CODEMINI_GLOBAL_DIR = directory;
  t.after(async () => {
    if (previous === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous;
    await fs.rm(directory, { recursive: true, force: true });
  });
  return directory;
}

test('soul names accept Unicode and reject anything unsafe as a file name', () => {
  for (const name of ['温柔猫', '小猫 cat', 'my.soul v2', 'my-soul', 'Ünïcödé', '中'.repeat(64)]) {
    assert.equal(soulNameProblem(name), '', name);
  }
  const rejected = {
    '': 'soul_name_empty',
    '   ': 'soul_name_empty',
    '.': 'soul_name_dots',
    '..': 'soul_name_dots',
    'a/b': 'soul_name_invalid_chars',
    'a\\b': 'soul_name_invalid_chars',
    '../escape': 'soul_name_invalid_chars',
    'a:b': 'soul_name_invalid_chars',
    'a*b': 'soul_name_invalid_chars',
    'a?b': 'soul_name_invalid_chars',
    'a"b': 'soul_name_invalid_chars',
    'a<b>': 'soul_name_invalid_chars',
    'a|b': 'soul_name_invalid_chars',
    'tab\there': 'soul_name_invalid_chars',
    'nul\u0000byte': 'soul_name_invalid_chars',
    ' lead': 'soul_name_edge',
    'trail ': 'soul_name_edge',
    '.hidden': 'soul_name_edge',
    'dot.': 'soul_name_edge',
    CON: 'soul_name_reserved',
    nul: 'soul_name_reserved',
    'Aux.txt': 'soul_name_reserved',
    com1: 'soul_name_reserved',
    LPT9: 'soul_name_reserved',
    'com¹': 'soul_name_reserved',
    ['a'.repeat(65)]: 'soul_name_too_long',
    ['中'.repeat(67)]: 'soul_name_too_long',
  };
  for (const [name, code] of Object.entries(rejected)) {
    assert.equal(soulNameProblem(name), code, JSON.stringify(name));
  }
  // Words that only start like a reserved device name are fine.
  assert.equal(soulNameProblem('console'), '');
  assert.equal(soulNameProblem('com10'), '');
});

test('a Chinese soul can be created, listed, read, edited, activated and deleted', async t => {
  const directory = await withGlobalDir(t);
  const created = await createSoul({ name: '温柔猫', content: '说话温柔一点', category: 'daily' });
  assert.deepEqual(created, { ok: true, name: '温柔猫', category: 'daily' });
  assert.equal(await fs.readFile(path.join(directory, 'souls', 'daily', '温柔猫.md'), 'utf8'), '说话温柔一点');

  const listed = (await listSouls({ soul: { daily: '温柔猫' } })).find((soul) => soul.name === '温柔猫');
  assert.deepEqual({ ...listed, preview: undefined }, { name: '温柔猫', category: 'daily', scope: 'custom', preview: undefined, active: true });
  assert.equal((await readSoulContent('温柔猫')).content, '说话温柔一点');

  await updateSoulContent('温柔猫', '更温柔');
  const loaded = await loadSoulPrompt({ soul: { daily: '温柔猫' } }, { context: 'daily' });
  assert.equal(loaded.name, '温柔猫');
  assert.match(loaded.prompt, /^\[Soul preset: 温柔猫 · daily\]\n更温柔$/);

  await deleteSoul('温柔猫');
  await assert.rejects(readSoulContent('温柔猫'), { code: 'soul_not_found' });
});

test('names are kept as typed instead of being silently rewritten', async t => {
  await withGlobalDir(t);
  const created = await createSoul({ name: 'my.soul v2', content: 'x', category: 'coding' });
  assert.equal(created.name, 'my.soul v2');
  assert.equal((await readSoulContent('my.soul v2')).name, 'my.soul v2');
  await assert.rejects(createSoul({ name: 'bad/name', content: 'x' }), { code: 'soul_name_invalid_chars' });
  await assert.rejects(createSoul({ name: 'CON', content: 'x' }), { code: 'soul_name_reserved' });
  await assert.rejects(createSoul({ name: 'ok', content: '  ' }), { code: 'soul_content_missing' });
  assert.deepEqual(await fs.readdir(path.join(getCustomSoulsDir(), 'coding')), ['my.soul v2.md']);
});

test('duplicate names are rejected across categories and case, for builtin and custom souls', async t => {
  await withGlobalDir(t);
  await assert.rejects(createSoul({ name: 'soft', content: 'x', category: 'coding' }), { code: 'soul_builtin_conflict' });
  await assert.rejects(createSoul({ name: 'DEFAULT', content: 'x', category: 'daily' }), { code: 'soul_builtin_conflict' });
  await createSoul({ name: 'Mine', content: 'x', category: 'coding' });
  await assert.rejects(createSoul({ name: 'mine', content: 'y', category: 'daily' }), { code: 'soul_exists' });
  await createSoul({ name: '温柔猫', content: 'x', category: 'daily' });
  await assert.rejects(createSoul({ name: '温柔猫', content: 'y', category: 'coding' }), { code: 'soul_exists' });
  // NFD input finds the NFC file a different OS may have written.
  await createSoul({ name: 'café', content: 'x', category: 'daily' });
  await assert.rejects(createSoul({ name: 'cafe\u0301', content: 'y', category: 'daily' }), { code: 'soul_exists' });
  assert.equal((await readSoulContent('CAFE\u0301')).name, 'café');
});

test('soul names never reach files outside the souls directory', async t => {
  const directory = await withGlobalDir(t);
  await fs.writeFile(path.join(directory, 'secret.md'), 'do not touch');
  await fs.mkdir(path.join(directory, 'souls', 'daily'), { recursive: true });
  for (const name of ['../secret', '../../secret', '..\\secret', 'daily/../../secret', path.join(directory, 'secret')]) {
    await assert.rejects(readSoulContent(name), { code: 'soul_not_found' }, name);
    await assert.rejects(updateSoulContent(name, 'pwned'), { code: 'soul_not_found' }, name);
    await assert.rejects(deleteSoul(name), { code: 'soul_not_found' }, name);
    const loaded = await loadSoulPrompt({ soul: { daily: name } }, { context: 'daily' });
    assert.equal(loaded.name, 'Default', name);
  }
  assert.equal(await fs.readFile(path.join(directory, 'secret.md'), 'utf8'), 'do not touch');
});

test('custom souls made under the old rules still resolve, including Windows device names', async t => {
  const directory = await withGlobalDir(t);
  const daily = path.join(directory, 'souls', 'daily');
  await fs.mkdir(daily, { recursive: true });
  await fs.writeFile(path.join(daily, 'old_soul-1.md'), 'legacy');
  await fs.writeFile(path.join(directory, 'souls', 'Flat.md'), 'flat legacy');
  if (process.platform !== 'win32') await fs.writeFile(path.join(daily, 'aux.md'), 'device-named');
  assert.equal((await readSoulContent('old_soul-1')).content, 'legacy');
  assert.equal((await readSoulContent('flat')).content, 'flat legacy');
  const loaded = await loadSoulPrompt({ soul: { daily: 'OLD_SOUL-1' } }, { context: 'daily' });
  assert.match(loaded.prompt, /legacy$/);
  if (process.platform !== 'win32') {
    assert.equal((await readSoulContent('aux')).content, 'device-named');
    await updateSoulContent('aux', 'edited');
    await deleteSoul('aux');
  }
  const names = (await listSouls({})).filter((soul) => soul.scope === 'custom').map((soul) => soul.name).sort();
  assert.deepEqual(names, ['Flat', 'old_soul-1']);
});

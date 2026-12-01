import test from 'node:test';
import assert from 'node:assert/strict';
import { activateSoul, createSoul, deleteSoul, fetchSoulContent, updateSoulContent } from '../codemini-web/client/src/hooks/use-api.js';
import { soulErrorMessage } from '../codemini-web/client/src/lib/soul-errors.js';
import { en } from '../codemini-web/client/i18n/en.js';
import { zh } from '../codemini-web/client/i18n/zh.js';

test('Soul detail requests disambiguate same-name daily and coding presets', async t => {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  const urls = [];
  globalThis.fetch = async url => { urls.push(url); return Response.json({ content: 'fixture' }); };
  await fetchSoulContent('Default', 'daily');
  await fetchSoulContent('Default', 'coding');
  assert.deepEqual(urls, ['/api/souls/Default/content?category=daily', '/api/souls/Default/content?category=coding']);
});

test('failed Soul activation rejects instead of letting the UI report success', async t => {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  globalThis.fetch = async () => Response.json({ error: true, message: 'Runtime is busy' }, { status: 409 });
  await assert.rejects(activateSoul('Default', 'daily'), /Runtime is busy/);
  globalThis.fetch = async () => Response.json({ ok: true, category: 'daily', name: 'Default' });
  assert.equal((await activateSoul('Default', 'daily')).ok, true);
});

test('failed Soul create, edit and delete reject with the server code so the dialog can stay open', async t => {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  const failures = [
    [() => createSoul({ name: 'soft', content: 'x', category: 'daily' }), 409, 'soul_builtin_conflict', 'Name conflicts with builtin soul'],
    [() => createSoul({ name: 'a/b', content: 'x', category: 'daily' }), 400, 'soul_name_invalid_chars', 'bad name'],
    [() => updateSoulContent('gone', 'x'), 404, 'soul_not_found', 'Custom soul not found'],
    [() => deleteSoul('Default'), 403, 'soul_builtin_readonly', 'Cannot delete builtin soul'],
  ];
  for (const [call, status, code, message] of failures) {
    globalThis.fetch = async () => Response.json({ error: true, code, message }, { status });
    await assert.rejects(call(), (error) => error.message === message && error.code === code);
  }
  globalThis.fetch = async () => new Response('', { status: 500 });
  await assert.rejects(createSoul({ name: 'x', content: 'y' }), /Request failed \(500\)/);
  globalThis.fetch = async () => Response.json({ ok: true, name: '温柔猫', category: 'daily' });
  assert.deepEqual(await createSoul({ name: '温柔猫', content: 'y', category: 'daily' }), { ok: true, name: '温柔猫', category: 'daily' });
});

test('every Soul error code the server sends has Chinese and English dialog text', () => {
  const codes = ['soul_name_empty', 'soul_name_dots', 'soul_name_invalid_chars', 'soul_name_edge', 'soul_name_reserved',
    'soul_name_too_long', 'soul_exists', 'soul_builtin_conflict', 'soul_builtin_readonly', 'soul_not_found', 'soul_content_missing'];
  for (const locale of [en, zh]) {
    const translate = (key) => locale[key] || key;
    for (const code of codes) {
      const error = Object.assign(new Error('server text'), { code });
      const message = soulErrorMessage(error, translate);
      assert.notEqual(message, 'server text', code);
      assert.equal(message, locale[`soulError_${code}`]);
    }
    assert.equal(soulErrorMessage(new Error('raw'), translate), 'raw');
    assert.equal(soulErrorMessage({}, translate), locale.saveSoulFailed);
    assert.equal(soulErrorMessage({}, translate, 'deleteSoulFailed'), locale.deleteSoulFailed);
  }
});

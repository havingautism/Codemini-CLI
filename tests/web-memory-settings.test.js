import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

globalThis.localStorage = {
  getItem: () => null,
  setItem: () => {},
};

const { SETTINGS_TABS } = await import(
  '../codemini-web/client/src/lib/settings-options.js'
);
const { buildSettingsFields } = await import(
  '../codemini-web/client/src/lib/settings-config.js'
);

test('Context settings expose a single memory switch', () => {
  const fields = buildSettingsFields().filter((field) =>
    field.path?.startsWith('memory.') || field.path === 'harness.distillation.memory_enabled');
  assert.deepEqual(fields.map(({ tab, path, control }) => ({ tab, path, control })), [
    { tab: 'context', path: 'memory.enabled', control: 'switch' },
  ]);
});

test('settings do not expose a Memory embedding tab or fields', async () => {
  assert.equal(SETTINGS_TABS.some((tab) => tab.id === 'memory'), false);
  const fields = buildSettingsFields();
  assert.equal(fields.some((field) => field.tab === 'memory' || String(field.path || '').startsWith('memory.embedding.')), false);
  const en = await fs.readFile('codemini-web/client/i18n/en.js', 'utf8');
  const zh = await fs.readFile('codemini-web/client/i18n/zh.js', 'utf8');
  for (const source of [en, zh]) {
    assert.doesNotMatch(source, /memoryEmbeddingEnabled:/);
    assert.doesNotMatch(source, /memoryEmbeddingModel:/);
    assert.doesNotMatch(source, /memoryEmbeddingBaseUrl:/);
    assert.doesNotMatch(source, /memoryEmbeddingApiKey:/);
  }
});

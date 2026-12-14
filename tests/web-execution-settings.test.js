import test from 'node:test';
import assert from 'node:assert/strict';
import { isWebConfigReadOnly, validateWebConfigValue } from '../codemini-web/shared/web-config-policy.js';
import { assertWebConfigWritable } from '../codemini-web/lib/web-security.js';
import { getDecisionProviderStatus } from '../codemini-web/client/src/lib/decision-provider-status.js';

test('task decisions require the selected external provider to be configured', () => {
  assert.deepEqual(getDecisionProviderStatus({ provider: 'rules' }), { ready: false, reason: 'rules_provider' });
  assert.deepEqual(getDecisionProviderStatus({ provider: 'jev' }), { ready: false, reason: 'missing_url' });
  assert.deepEqual(getDecisionProviderStatus({ provider: 'jev', baseUrl: 'https://example.test/decisions' }), { ready: false, reason: 'missing_key' });
  assert.equal(getDecisionProviderStatus({ provider: 'jev', baseUrl: 'https://example.test/decisions', hasApiKey: true }).ready, true);
  assert.equal(getDecisionProviderStatus({ provider: 'laya', baseUrl: 'http://127.0.0.1:8765' }).ready, true);
  assert.equal(getDecisionProviderStatus({ provider: 'laya', baseUrl: 'file:///tmp/decide' }).reason, 'invalid_url');
});

test('Web shell policy accepts only a boolean and single-line command patterns', () => {
  const toggle = 'policy.no_review_allow_all_commands';
  const rules = 'policy.shell_denies';
  for (const key of [toggle, rules]) {
    assert.doesNotThrow(() => assertWebConfigWritable(key));
    assert.throws(() => assertWebConfigWritable(key + '.value'));
  }
  assert.doesNotThrow(() => validateWebConfigValue(toggle, true));
  assert.throws(() => validateWebConfigValue(toggle, 'true'));
  for (const value of [[], ['git push *', 'npm publish *']]) {
    assert.doesNotThrow(() => validateWebConfigValue(rules, value));
  }
  for (const value of ['git push *', [null], [' '], ['one\ntwo'], [{}]]) {
    assert.throws(() => validateWebConfigValue(rules, value));
  }
});

test('execution limits are editable only at exact keys with bounded integer values', () => {
  for (const [key, min, max] of [['execution.max_steps', 1, 1000], ['execution.incomplete_retries', 0, 10]]) {
    assert.equal(isWebConfigReadOnly(key), false);
    assert.doesNotThrow(() => assertWebConfigWritable(key));
    for (const value of [min, max]) assert.doesNotThrow(() => validateWebConfigValue(key, value));
    for (const value of [min - 1, max + 1, 1.5, null, '', '500', {}, Infinity]) assert.throws(() => validateWebConfigValue(key, value));
  }
  for (const key of ['sandbox.network', 'webui.terminal_enabled', 'policy.safe_mode', 'policy.allow_dangerous_commands']) {
    assert.equal(isWebConfigReadOnly(key), false);
    assert.doesNotThrow(() => assertWebConfigWritable(key));
  }
  assert.doesNotThrow(() => validateWebConfigValue('sandbox.network', 'none'));
  assert.doesNotThrow(() => validateWebConfigValue('sandbox.network', 'allow-all'));
  assert.throws(() => validateWebConfigValue('sandbox.network', true));
  assert.doesNotThrow(() => validateWebConfigValue('policy.safe_mode', false));
  assert.throws(() => validateWebConfigValue('policy.safe_mode', 'false'));
  assert.doesNotThrow(() => validateWebConfigValue('policy.allowed_paths', ['D:\\shared']));
  assert.throws(() => validateWebConfigValue('policy.allowed_paths', '[]'));
  for (const key of ['execution', 'execution.approval_mode', 'execution.mode', 'sandbox.mode', 'execution.max_steps.value', 'execution.__proto__.max_steps']) {
    assert.throws(() => assertWebConfigWritable(key), undefined, key);
  }
  for (const key of ['feishu', 'feishu.app_secret', 'feishu.allow_full_access']) {
    assert.throws(() => assertWebConfigWritable(key), undefined, key);
  }
});

test('settings show new limits and security status with matching defaults and ranges in both languages', async t => {
  const previousStorage = globalThis.localStorage;
  const previousDocument = globalThis.document;
  globalThis.localStorage = { getItem: () => null, setItem: () => {} };
  globalThis.document = { documentElement: {} };
  t.after(() => {
    if (previousStorage === undefined) delete globalThis.localStorage; else globalThis.localStorage = previousStorage;
    if (previousDocument === undefined) delete globalThis.document; else globalThis.document = previousDocument;
  });
  const { buildSettingsFields } = await import('../codemini-web/client/src/lib/settings-config.js');
  const { SETTINGS_TABS, getSettingsOptions } = await import('../codemini-web/client/src/lib/settings-options.js');
  const { setLocale } = await import('../codemini-web/client/i18n/index.js');
  const tabIds = SETTINGS_TABS.map((tab) => tab.id);
  assert.ok(tabIds.includes('decision'));
  assert.ok(tabIds.indexOf('decision') < tabIds.indexOf('execution'));
  assert.equal(tabIds.includes('harness'), false);
  assert.equal(tabIds.includes('feishu'), false);
  for (const locale of ['zh', 'en']) {
    setLocale(locale);
    const fields = buildSettingsFields();
    const projectInstructions = fields.find(f => f.path === 'context.project_instructions_enabled');
    assert.equal(projectInstructions?.tab, 'context');
    assert.equal(projectInstructions?.control, 'switch');
    assert.match(projectInstructions?.help, /AGENTS\.md.*CLAUDE\.md/);
    assert.equal(isWebConfigReadOnly(projectInstructions.path), false);
    assert.ok(fields.every(({ path }) => !path.startsWith('feishu.')));
    const steps = fields.find(f => f.path === 'execution.max_steps');
    assert.equal(steps.tab, 'execution'); assert.equal(steps.min, 1); assert.equal(steps.max, 1000); assert.equal(steps.placeholder, '500');
    const retries = fields.find(f => f.path === 'execution.incomplete_retries');
    assert.equal(retries.min, 0); assert.equal(retries.max, 10); assert.equal(retries.placeholder, '3');
    for (const key of ['execution.mode', 'execution.approval_mode', 'sandbox.mode']) {
      assert.equal(fields.some(f => f.path === key), false, key);
    }
    assert.equal(fields.some(f => f.path === 'policy.allow_dangerous_commands'), false);
    const denies = fields.find(f => f.path === 'policy.shell_denies');
    assert.equal(denies.tab, 'policy');
    assert.equal(denies.control, 'textarea');
    assert.match(denies.help, /git push \*/);
    for (const key of ['sandbox.network', 'webui.terminal_enabled', 'policy.safe_mode', 'policy.no_review_allow_all_commands']) {
      const field = fields.find(f => f.path === key);
      assert.equal(field.control, 'switch');
      assert.equal(isWebConfigReadOnly(key), false);
      assert.equal(field.cliExample, undefined);
      assert.ok(field.help.length > 20);
    }
    assert.equal(fields.find(f => f.path === 'sandbox.network').onValue, 'allow-all');
    assert.equal(fields.find(f => f.path === 'policy.allowed_paths').control, 'textarea');
    assert.equal(fields.some(f => f.path === 'model.fast_name'), false);
    const autoCompact = fields.find(f => f.path === 'context.auto_compact');
    assert.equal(autoCompact?.tab, 'context');
    assert.equal(autoCompact?.control, 'switch');
    assert.ok(autoCompact.help.length > 20);
    assert.notEqual(autoCompact.label, autoCompact.path);
    const buffer = fields.find(f => f.path === 'context.buffer');
    assert.equal(buffer?.control, 'input');
    assert.equal(buffer?.placeholder, '15%');
    assert.ok(buffer.help.length > 20);
    const keep = fields.find(f => f.path === 'context.summary_keep_tokens');
    assert.equal(keep?.control, 'number');
    assert.equal(keep?.placeholder, '15000');
    assert.ok(fields.some(f => f.path === 'context.microcompact_enabled'));
    for (const key of ['context.preflight_trigger_pct', 'context.hard_limit_pct', 'context.microcompact_keep_recent']) {
      assert.equal(fields.some(f => f.path === key), false, key);
    }
    assert.equal(fields.some(f => f.path === 'harness.distillation.memory_enabled'), false);
    for (const key of ['skill_enabled', 'mode', 'confidence_threshold', 'max_candidates']) {
      const field = fields.find(f => f.path === `harness.distillation.${key}`);
      assert.equal(field?.tab, 'decision');
      assert.ok(field.help.length > 20);
      assert.notEqual(field.label, field.path);
      assert.equal(isWebConfigReadOnly(field.path), false);
    }
    assert.deepEqual(getSettingsOptions('distillationMode').map(option => option.value), ['shadow', 'filter']);
    for (const key of [
      'harness.provider',
      'harness.providers.jev.base_url',
      'harness.providers.jev.api_key', 'harness.providers.jev.model',
      'harness.providers.laya.base_url', 'harness.providers.laya.model',
      'jev.enabled',
    ]) {
      assert.equal(fields.find(f => f.path === key)?.tab, 'decision', key);
    }
    for (const key of ['harness.enabled', 'harness.decision_mode', 'harness.rollout.enabled']) {
      assert.equal(fields.find(f => f.path === key)?.tab, 'decision', key);
    }
    assert.equal(fields.some(f => f.path === 'jev.api_key' || f.path === 'jev.model'), false);
    assert.equal(fields.find(f => f.path === 'harness.provider')?.control, 'select');
    assert.equal(fields.some(f => f.path === 'harness.providers.jev.enabled' || f.path === 'harness.providers.laya.enabled'), false);
    for (const provider of ['rules', 'jev', 'laya']) {
      const getValue = (path) => path === 'harness.provider' ? provider : false;
      for (const name of ['jev', 'laya']) {
        for (const field of fields.filter(f => f.path.startsWith(`harness.providers.${name}.`))) {
          assert.equal(field.visibleWhen({ getValue }), provider === name, `${provider}: ${field.path}`);
        }
      }
    }
    const review = fields.find(f => f.path === 'jev.enabled');
    assert.equal(review.visibleWhen({ getValue: () => false }), false);
    assert.equal(review.visibleWhen({ getValue: (path) => path === 'harness.provider' ? 'jev' : false }), true);
    assert.equal(review.visibleWhen({ getValue: (path) => path === 'jev.enabled' }), true);
  }
});

test('model profiles use their dedicated whole-document settings writer', () => {
  for (const key of ['model_profiles', 'model_profiles.enabled', 'model_profiles.assignments.main', 'model_profiles.profiles.0.model']) {
    assert.equal(isWebConfigReadOnly(key), true, key);
    assert.throws(() => assertWebConfigWritable(key), undefined, key);
  }
  assert.doesNotThrow(() => assertWebConfigWritable('model.name'));
});

test('the connection settings tab is labeled as the provider, not the request protocol', async () => {
  const [{ SETTINGS_TABS }, { zh }, { en }] = await Promise.all([
    import('../codemini-web/client/src/lib/settings-options.js'),
    import('../codemini-web/client/i18n/zh.js'),
    import('../codemini-web/client/i18n/en.js'),
  ]);
  const tab = SETTINGS_TABS.find(({ id }) => id === 'connection');
  assert.equal(tab?.labelKey, 'modelProviderTab');
  assert.equal(zh[tab.labelKey], '供应商');
  assert.equal(en[tab.labelKey], 'Providers');
  assert.equal(zh.providerProtocol, 'API 协议');
  assert.notEqual(zh.modelProviderManage, zh.modelProviderActive);
});

test('short profile reasoning labels still distinguish omitting a parameter from sending off', async () => {
  const [{ zh }, { en }] = await Promise.all([
    import('../codemini-web/client/i18n/zh.js'),
    import('../codemini-web/client/i18n/en.js'),
  ]);
  assert.deepEqual(
    [zh.profileReasoningDefault, zh.profileReasoningExplicit, zh.profileReasoningOff],
    ['自动', '手动', '关闭'],
  );
  assert.deepEqual(
    [en.profileReasoningDefault, en.profileReasoningExplicit, en.profileReasoningOff],
    ['Auto', 'Manual', 'Off'],
  );
  assert.match(zh.profileReasoningHelp, /自动不传思考参数.*关闭需网关支持/);
  assert.equal(zh.modelProfilePurpose_background, zh.reasoningPurposeBackground);
  assert.equal(zh.modelProfilePurpose_review, zh.autoMode);
});

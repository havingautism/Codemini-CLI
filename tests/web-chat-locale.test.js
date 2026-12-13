import assert from 'node:assert/strict';
import test from 'node:test';

test('chat timestamps and automatic review follow the selected UI language', async (t) => {
  const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: () => null, setItem: () => {} },
  });
  t.after(() => {
    if (storage) Object.defineProperty(globalThis, 'localStorage', storage);
    else delete globalThis.localStorage;
  });
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 12, 18).getTime() });
  const { setLocale, t: translate } = await import('../codemini-web/client/i18n/index.js');
  const { formatTimestamp } = await import('../codemini-web/client/utils/time.js');
  const { getApprovalModeOptions } = await import('../codemini-web/client/src/lib/settings-options.js');
  const yesterday = new Date(2026, 11, 11, 2, 46).toISOString();
  const today = new Date(2026, 11, 12, 14, 46);

  for (const [locale, label, dateTime, time] of [
    ['en', 'Auto Review', 'Dec 11 02:46 AM', '02:46 PM'],
    ['zh', '自动审阅', '12月11日 02:46', '14:46'],
  ]) {
    setLocale(locale);
    assert.equal(formatTimestamp(yesterday), dateTime);
    assert.equal(formatTimestamp(today), time);
    assert.equal(getApprovalModeOptions().find(option => option.value === 'auto').label, label);
    assert.ok(translate('approvalModeHelp').includes(label));
  }
});

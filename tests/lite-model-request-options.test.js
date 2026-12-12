import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_LITE_TIMEOUT_MS, resolveAuxiliaryModel, resolveLiteTimeoutMs, resolveModelTimeoutMs } from '../src/core/model-settings.js';
import { loadConfig } from '../src/core/config-store.js';
import { WEB_CONFIG_INTEGER_LIMITS } from '../codemini-web/shared/web-config-policy.js';

test('Lite timeouts use the same defaults and bounds in settings and runtime', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-lite-timeout-'));
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  process.env.CODEMINI_GLOBAL_DIR = directory;
  t.after(async () => {
    if (previous === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous;
    await fs.rm(directory, { recursive: true, force: true });
  });
  const bounds = WEB_CONFIG_INTEGER_LIMITS['model.fast_timeout_ms'];
  assert.deepEqual(bounds, { min: 1000, max: 1800000 });
  const config = { gateway: { timeout_ms: 123456 }, model: { fast_name: 'fast', fast_timeout_ms: 4321 } };
  assert.equal(resolveModelTimeoutMs(config), 123456);
  config.runtime = { use_fast_model: true };
  assert.equal(resolveModelTimeoutMs(config), 4321);
  config.model.fast_enabled = false;
  assert.equal(resolveModelTimeoutMs(config), 123456);
  assert.equal((await loadConfig()).model.fast_timeout_ms, DEFAULT_LITE_TIMEOUT_MS);
  for (const [input, output] of [['abc', 60000], [0, 60000], [10, 1000], ['120000', 120000], [4294967296, 1800000]]) {
    const model = { fast_timeout_ms: input };
    assert.equal(resolveLiteTimeoutMs({ model }), output);
    assert.equal(resolveAuxiliaryModel({ model: { ...model, fast_name: 'fixture-lite' } }).timeoutMs, output);
    await fs.writeFile(path.join(directory, 'config.json'), JSON.stringify({ model }));
    assert.equal((await loadConfig()).model.fast_timeout_ms, output);
  }
});

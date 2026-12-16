import test from 'node:test';
import assert from 'node:assert/strict';
import { CONTEXT_TOKEN_PRESETS, OUTPUT_TOKEN_PRESETS, AGENT_STEP_PRESETS } from '../codemini-web/client/src/lib/settings-number-presets.js';
import { validateModelProfileSettings } from '../src/core/model-profiles.js';
import { validateWebConfigValue } from '../codemini-web/shared/web-config-policy.js';

test('token presets have explicit binary values accepted by Profile validation', () => {
  assert.equal(CONTEXT_TOKEN_PRESETS.find(({ label }) => label === '128K').value, 131072);
  assert.equal(CONTEXT_TOKEN_PRESETS.at(-1).value, 1048576);
  assert.equal(OUTPUT_TOKEN_PRESETS.find(({ label }) => label === '8K').value, 8192);
  for (const [index, { value }] of CONTEXT_TOKEN_PRESETS.entries()) {
    const output = OUTPUT_TOKEN_PRESETS[index].value;
    const validated = validateModelProfileSettings({
      enabled: true,
      profiles: [{ id: 'qa', name: 'QA', model: 'qa-model', max_context_tokens: value, max_output_tokens: output }],
      assignments: { main: 'qa' },
    });
    assert.equal(validated.profiles[0].max_context_tokens, value);
    assert.equal(validated.profiles[0].max_output_tokens, output);
  }
});

test('maximum steps presets respect the existing Web config limits', () => {
  for (const { value } of AGENT_STEP_PRESETS) {
    assert.doesNotThrow(() => validateWebConfigValue('execution.max_steps', value));
  }
});

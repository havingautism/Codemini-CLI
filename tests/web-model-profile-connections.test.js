import test from 'node:test';
import assert from 'node:assert/strict';
import { getModelProfileSettings, validateModelProfileSettings } from '../src/core/model-profiles.js';
import { mergeModelProfileConnectionKeys } from '../codemini-web/lib/model-profile-connections.js';
import { changesActiveProfileDestination, prepareModelProfileDraft, presentModelProfiles } from '../codemini-web/client/src/lib/model-profile-draft.js';

const origin = { protocol: 'openai-compatible', base_url: 'https://work.example/v1' };
const remote = { id: 'remote', name: 'Remote', protocol: 'openai-compatible', base_url: 'https://remote.example/v1' };
const secrets = {
  model_profiles: {
    enabled: true,
    profiles: [{ id: 'work', name: 'Work', model: 'same-model' }, { id: 'remote', name: 'Remote', model: 'same-model', connection_id: 'remote' }],
    assignments: { main: 'work' },
    connections: [{ ...remote, api_key: 'synthetic-key' }],
  },
};

test('provider secrets are redacted, retained in place, and not reused for a changed destination', () => {
  const view = getModelProfileSettings(secrets);
  assert.equal(view.connections[0].hasApiKey, true);
  assert.equal(Object.hasOwn(view.connections[0], 'api_key'), false);
  const input = prepareModelProfileDraft(view);
  assert.equal(Object.hasOwn(input.connections[0], 'hasApiKey'), false);
  assert.equal(mergeModelProfileConnectionKeys(secrets, input).connections[0].api_key, 'synthetic-key');
  input.connections[0].base_url = 'https://new.example/v1';
  assert.throws(() => mergeModelProfileConnectionKeys(secrets, input), /Replace or clear/);
  input.connections[0].api_key = 'replacement-fixture';
  assert.equal(mergeModelProfileConnectionKeys(secrets, input).connections[0].api_key, 'replacement-fixture');
  view.connections[0].api_key = null;
  assert.equal(mergeModelProfileConnectionKeys(secrets, prepareModelProfileDraft(view)).connections[0].api_key, '');
});

test('validating and posting an unrelated Profile edit cannot erase provider keys', () => {
  const draft = getModelProfileSettings(secrets);
  draft.profiles[1].reasoning = 'high';
  const submit = () => {
    const body = JSON.stringify(validateModelProfileSettings(prepareModelProfileDraft(draft)));
    return mergeModelProfileConnectionKeys(secrets, JSON.parse(body)).connections[0].api_key;
  };
  assert.equal(submit(), 'synthetic-key');
  draft.connections[0].api_key = '  ';
  assert.equal(submit(), 'synthetic-key');
  draft.connections[0].base_url = 'https://other.example/v1';
  assert.throws(submit, /Replace or clear/);
  draft.connections[0].api_key = 'replacement';
  assert.equal(submit(), 'replacement');
  draft.connections[0].api_key = null;
  assert.equal(submit(), '');
});

test('an older gateway is presented as one provider and keeps its key on save', () => {
  const stored = getModelProfileSettings({
    sdk: { provider: 'openai-compatible' },
    gateway: { base_url: 'https://api.deepseek.com', api_key: 'legacy-key' },
    model: { name: 'deepseek-chat' },
  });
  const view = {
    sdk: { provider: 'openai-compatible' },
    gateway: { base_url: 'https://api.deepseek.com', hasApiKey: true },
    model_profiles: stored,
  };
  const presented = presentModelProfiles(view);
  assert.equal(presented.enabled, true);
  assert.equal(presented.connections[0].name, 'DeepSeek');
  assert.equal(presented.connections[0].hasApiKey, true);
  assert.equal(presented.profiles[0].connection_id, presented.connections[0].id);
  const legacy = { protocol: 'openai-compatible', base_url: 'https://api.deepseek.com' };
  assert.equal(changesActiveProfileDestination(stored, prepareModelProfileDraft(presented), legacy, legacy), false);
  assert.equal(presentModelProfiles({ ...view, model_profiles: presented }), presented);
  const saved = mergeModelProfileConnectionKeys({
    sdk: view.sdk,
    gateway: { base_url: 'https://api.deepseek.com', api_key: 'legacy-key' },
    model_profiles: stored,
  }, prepareModelProfileDraft(presented));
  assert.equal(saved.connections[0].api_key, 'legacy-key');
  const moved = prepareModelProfileDraft(structuredClone(presented));
  moved.connections[0].base_url = 'https://other.example/v1';
  assert.equal(Object.hasOwn(mergeModelProfileConnectionKeys({
    sdk: view.sdk,
    gateway: { base_url: 'https://api.deepseek.com', api_key: 'legacy-key' },
    model_profiles: stored,
  }, moved).connections[0], 'api_key'), false);
});

test('only an effective change of assigned model destination needs a routing warning', () => {
  const before = getModelProfileSettings(secrets);
  assert.equal(changesActiveProfileDestination(before, before, origin, remote), true);
  const remoteOnly = { ...before, assignments: { main: 'remote' } };
  assert.equal(changesActiveProfileDestination(remoteOnly, remoteOnly, origin, remote), false);
  const proposed = structuredClone(before);
  proposed.connections[0].base_url = 'https://new.example/v1';
  assert.equal(changesActiveProfileDestination(before, proposed, origin), false);
  proposed.assignments.subagent = 'remote';
  assert.equal(changesActiveProfileDestination(before, proposed, origin), true);
  const after = structuredClone(before);
  after.assignments.title = 'remote';
  assert.equal(changesActiveProfileDestination(before, after, origin), true);
  const same = structuredClone(before);
  same.profiles[0].reasoning = 'high';
  assert.equal(changesActiveProfileDestination(before, same, origin), false);
});

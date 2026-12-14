import { secretSettingWrite } from './secret-settings.js';

export const LEGACY_CONNECTION_ID = 'legacy';

// Presence flags and local drafts are never part of the write contract.
export function prepareModelProfileDraft(value) {
  const connections = (value.connections || []).map(({ hasApiKey: _present, api_key: draft, ...connection }) => {
    const key = secretSettingWrite(draft);
    return key === undefined ? connection : { ...connection, api_key: key };
  });
  return { ...value, connections };
}

const purposes = ['main', 'subagent', 'background', 'title', 'compact', 'review'];

function effectiveConnection(settings, purpose) {
  if (!settings?.enabled) return LEGACY_CONNECTION_ID;
  const a = settings.assignments || {};
  const main = a.main || '';
  const background = a.background || main;
  const id = purpose === 'main' || purpose === 'subagent' ? (a[purpose] || main)
    : (a[purpose] || background);
  return settings.profiles.find((profile) => profile.id === id)?.connection_id || LEGACY_CONNECTION_ID;
}

function connectionKey(settings, purpose, legacy) {
  const connection = effectiveConnection(settings, purpose);
  const selected = connection === LEGACY_CONNECTION_ID ? legacy
    : settings.connections?.find((item) => item.id === connection);
  if (!selected) return '';
  const base = String(selected.base_url || '').trim().replace(/\/+$/, '');
  return JSON.stringify([selected.protocol || '', base]);
}

// A connection used only by an unassigned draft profile does not receive user
// context. Compare the effective routes, not model IDs or connection labels.
export function changesActiveProfileDestination(before, after, legacy, nextLegacy = legacy) {
  if (!(before?.enabled || after?.enabled)) return false;
  return purposes.some((purpose) => connectionKey(before, purpose, legacy)
    !== connectionKey(after, purpose, nextLegacy));
}

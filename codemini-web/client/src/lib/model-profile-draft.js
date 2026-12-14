import { secretSettingWrite } from './secret-settings.js';
import catalog from '../../../shared/gateway-provider-catalog.json' with { type: 'json' };

export const LEGACY_CONNECTION_ID = 'legacy';

function endpoint(value) {
  return String(value || '').trim().replace(/\/+$/, '');
}

function providerName(protocol, baseUrl) {
  const url = endpoint(baseUrl);
  const preset = catalog.providers.find((entry) => entry.protocol === protocol && endpoint(entry.baseUrl) === url);
  if (preset?.name) return preset.name;
  try { return new URL(url).host; } catch { return 'Provider'; }
}

function nextConnectionId(connections) {
  const taken = new Set(connections.map((item) => item.id));
  if (!taken.has('gateway')) return 'gateway';
  let suffix = 2;
  while (taken.has(`gateway-${suffix}`)) suffix += 1;
  return `gateway-${suffix}`;
}

// Show the saved gateway as a normal provider. Profiles then pick it by id.
// This does not write the config; saving the draft copies the stored key.
export function presentModelProfiles(config) {
  const source = config?.model_profiles;
  if (!source || typeof source !== 'object' || Array.isArray(source)) return source;
  const profiles = (source.profiles || []).map((profile) => ({ ...profile }));
  const connections = (source.connections || []).map((connection) => ({ ...connection }));
  const protocol = config?.sdk?.provider === 'anthropic' ? 'anthropic' : 'openai-compatible';
  const baseUrl = endpoint(config?.gateway?.base_url);
  let changed = false;
  const unresolved = () => profiles.some((profile) => !profile.connection_id || profile.connection_id === LEGACY_CONNECTION_ID);
  if (unresolved() && /^https?:\/\//i.test(baseUrl)) {
    let match = connections.find((item) => item.protocol === protocol && endpoint(item.base_url) === baseUrl);
    if (!match) {
      match = {
        id: nextConnectionId(connections),
        name: providerName(protocol, baseUrl).slice(0, 80),
        protocol,
        base_url: baseUrl,
        hasApiKey: config?.gateway?.hasApiKey === true,
      };
      connections.push(match);
      changed = true;
    }
    for (const profile of profiles) {
      if (!profile.connection_id || profile.connection_id === LEGACY_CONNECTION_ID) {
        profile.connection_id = match.id;
        changed = true;
      }
    }
  } else if (!connections.length && /^https?:\/\//i.test(baseUrl)) {
    connections.push({
      id: 'gateway',
      name: providerName(protocol, baseUrl).slice(0, 80),
      protocol,
      base_url: baseUrl,
      hasApiKey: config?.gateway?.hasApiKey === true,
    });
    changed = true;
  }
  const enabled = profiles.length > 0 && profiles.every((profile) => profile.connection_id && profile.connection_id !== LEGACY_CONNECTION_ID)
    ? true
    : Boolean(source.enabled);
  if (!changed && enabled === Boolean(source.enabled)) return source;
  return {
    enabled,
    profiles,
    assignments: { ...(source.assignments || {}) },
    connections,
  };
}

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

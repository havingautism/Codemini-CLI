import { validateModelProfileSettings } from '../../src/core/model-profiles.js';

// The browser gets only presence flags. Omitted secrets are preserved for the
// same saved endpoint and protocol; an explicit empty value clears the key.
export function mergeModelProfileConnectionKeys(config, input) {
  const normalized = validateModelProfileSettings(input, config?.sdk?.provider);
  const previous = new Map((config?.model_profiles?.connections || []).map((connection) => [connection.id, connection]));
  const submitted = new Map((input.connections || []).map((connection) => [connection.id.trim(), connection]));
  return {
    ...normalized,
    connections: (normalized.connections || []).map((connection) => {
      const old = previous.get(connection.id);
      if (!Object.hasOwn(submitted.get(connection.id) || {}, 'api_key')) {
        const legacyKey = old?.api_key;
        if (legacyKey && (old.base_url !== connection.base_url || old.protocol !== connection.protocol)) {
          throw new Error('Replace or clear the saved API key before changing the provider endpoint or protocol.');
        }
        if (legacyKey) return { ...connection, api_key: legacyKey };
        const gatewayKey = String(config?.gateway?.api_key || '');
        const gatewayUrl = String(config?.gateway?.base_url || '').trim().replace(/\/+$/, '');
        const sameGateway = gatewayKey
          && connection.protocol === config?.sdk?.provider
          && connection.base_url.replace(/\/+$/, '') === gatewayUrl;
        return sameGateway ? { ...connection, api_key: gatewayKey } : connection;
      }
      return connection;
    }),
  };
}

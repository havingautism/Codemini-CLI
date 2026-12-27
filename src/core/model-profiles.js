import { normalizeReasoningParameter, resolveConfiguredReasoningEffort } from './provider/reasoning-effort.js';

const LEGACY_CONTEXT = Symbol('legacy context limit');
const LEGACY_LIMITS = Symbol('gateway request defaults');
const LEGACY = Symbol("legacy model connection");
const PROTOCOLS = ["openai-compatible", "anthropic"];
export const MODEL_PROFILE_PURPOSES = ['main', 'subagent', 'background', 'review', 'title', 'compact'];
const PROFILE_FIELDS = ['id', 'name', 'model', 'reasoning', 'reasoning_send_disabled', 'reasoning_parameter', 'timeout_ms', 'max_retries', 'max_context_tokens', 'max_output_tokens', 'vision', 'connection_id'];
const REASONING = new Set(['auto', 'off', 'low', 'medium', 'high', 'xhigh', 'max']);
const ID = /^[A-Za-z0-9_-]{1,64}$/;

function checkFields(value, allowed, scope) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !allowed.includes(key))) {
    throw new Error(`Invalid ${scope} fields`);
  }
}

function label(value, key, length) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > length || /[\x00-\x1f\x7f]/.test(text)) {
    throw new Error(`Invalid profile ${key}`);
  }
  return text;
}

function normalizeProfile(input) {
  checkFields(input, PROFILE_FIELDS, 'model profile');
  const id = label(input.id, 'id', 64);
  if (!ID.test(id) || ['__proto__', 'constructor', 'prototype'].includes(id)) throw new Error('Invalid profile id');
  const profile = {
    id,
    name: label(input.name, 'name', 80),
    model: label(input.model, 'model', 256),
    reasoning: input.reasoning ?? 'auto',
  };
  if (input.connection_id != null) profile.connection_id = label(input.connection_id, 'connection id', 64);
  if (input.reasoning_send_disabled !== undefined) {
    if (typeof input.reasoning_send_disabled !== 'boolean') throw new Error('Invalid profile reasoning_send_disabled');
    profile.reasoning_send_disabled = input.reasoning_send_disabled;
  }
  const parameter = normalizeReasoningParameter(input.reasoning_parameter);
  if (parameter) profile.reasoning_parameter = parameter;
  if (!REASONING.has(profile.reasoning)) throw new Error('Invalid profile reasoning');
  if (input.max_retries != null && input.max_retries !== '') {
    if (!Number.isSafeInteger(input.max_retries) || input.max_retries < 0 || input.max_retries > 10) {
      throw new Error('Invalid profile max_retries');
    }
    profile.max_retries = input.max_retries;
  }
  for (const key of ['timeout_ms', 'max_context_tokens', 'max_output_tokens']) {
    const value = input[key];
    if (value == null || value === '') continue;
    if (!Number.isSafeInteger(value) || value <= 0
        || (key === 'timeout_ms' && (value < 1000 || value > 1800000))) {
      throw new Error(`Invalid profile ${key}`);
    }
    profile[key] = value;
  }
  if (input.vision != null) {
    if (typeof input.vision !== 'boolean') throw new Error('Invalid profile vision');
    profile.vision = input.vision;
  }
  return profile;
}

/** Validate the list and all references as a unit, including when disabling it. */
export function validateModelProfileSettings(input, legacyProtocol = 'openai-compatible') {
  checkFields(input, ['enabled', 'profiles', 'assignments', 'connections'], 'model_profiles');
  if (typeof input.enabled !== 'boolean' || !Array.isArray(input.profiles) || input.profiles.length > 100) {
    throw new Error('Invalid model_profiles: expected enabled and up to 100 profiles');
  }
  const source = input.connections ?? [];
  if (!Array.isArray(source) || source.length > 100) throw new Error('Invalid model connections');
  const connectionIds = new Set(['legacy']);
  const connections = source.map(entry => {
    checkFields(entry, ['id', 'name', 'protocol', 'base_url', 'api_key'], 'model connection');
    const id = label(entry.id, 'connection id', 64);
    if (!ID.test(id) || connectionIds.has(id) || ['__proto__', 'constructor', 'prototype'].includes(id)) {
      throw new Error('Invalid or duplicate connection id');
    }
    connectionIds.add(id);
    if (!PROTOCOLS.includes(entry.protocol)) throw new Error('Invalid connection protocol');
    let url;
    try { url = new URL(label(entry.base_url, 'connection URL', 2048)); } catch {
      throw new Error('Invalid connection URL');
    }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || entry.base_url.includes('?') || entry.base_url.includes('#')) {
      throw new Error('Invalid connection URL');
    }
    const apiKey = entry.api_key ?? '';
    if (typeof apiKey !== 'string' || apiKey.length > 8192 || /[\x00-\x1f\x7f]/.test(apiKey)) throw new Error('Invalid connection key');
    // The Web client validates before serializing. Omission keeps the saved
    // key, while an explicit empty string confirms its removal.
    return {
      id, name: label(entry.name, 'connection name', 80), protocol: entry.protocol,
      base_url: url.href.replace(/\/$/, ''),
      ...(Object.hasOwn(entry, 'api_key') ? { api_key: apiKey.trim() } : {}),
    };
  });
  const profiles = input.profiles.map(normalizeProfile);
  if (profiles.some(profile => !connectionIds.has(profile.connection_id || 'legacy'))) throw new Error('Unknown profile connection');
  for (const profile of profiles) {
    const protocol = connections.find(item => item.id === profile.connection_id)?.protocol ?? legacyProtocol;
    normalizeReasoningParameter(profile.reasoning_parameter, protocol);
  }
  const ids = new Set(profiles.map(profile => profile.id));
  if (ids.size !== profiles.length) throw new Error('Duplicate profile id');
  const supplied = input.assignments ?? {};
  checkFields(supplied, MODEL_PROFILE_PURPOSES, 'model profile assignments');
  const assignments = {};
  for (const purpose of MODEL_PROFILE_PURPOSES) {
    const id = supplied[purpose] ?? '';
    if (id !== '' && !ids.has(id)) throw new Error(`Unknown profile for ${purpose}`);
    assignments[purpose] = id;
  }
  if (input.enabled && !assignments.main) throw new Error('Choose a main profile');
  return { enabled: input.enabled, profiles, assignments, ...(input.connections != null ? { connections } : {}) };
}

// Produce a draft only. Opening settings must not migrate the file or change
// legacy Lite routing, especially for users who switch between CLI and Web.
export function getModelProfileSettings(config = {}) {
  if (config.model_profiles != null) {
    const normalized = validateModelProfileSettings(config.model_profiles, config[LEGACY]?.sdkProvider ?? config.sdk?.provider);
    if (normalized.connections) normalized.connections = normalized.connections.map(({ api_key, ...connection }) => ({
      ...connection, hasApiKey: Boolean(api_key),
    }));
    return normalized;
  }
  const settings = config.model || {};
  const main = String(settings.name || '').trim();
  const lite = String(settings.fast_name || settings.lite_name || '').trim();
  const profiles = [];
  const seed = (fast, model) => {
    const prefix = fast ? 'fast_' : '';
    const value = key => settings[prefix + key];
    const timeout = Number(fast ? settings.fast_timeout_ms : config.gateway?.timeout_ms);
    const vision = value('vision') ?? settings.vision;
    return {
      id: fast ? 'lite' : 'main', name: fast ? 'Lite' : 'Main', model,
      reasoning: resolveConfiguredReasoningEffort({
        enabled: value('reasoning_enabled'), auto: value('reasoning_auto') ?? fast,
        effort: value('reasoning_effort'),
      }),
      ...([false, 'false'].includes(value('reasoning_send_disabled') ?? !fast) ? { reasoning_send_disabled: false } : {}),
      vision: vision !== false && vision !== 'false',
      timeout_ms: Number.isFinite(timeout) && timeout > 0
        ? Math.min(1800000, Math.max(1000, Math.floor(timeout))) : fast ? 60000 : 1800000,
      ...(Number.isSafeInteger(settings.max_context_tokens) && settings.max_context_tokens > 0
        ? { max_context_tokens: settings.max_context_tokens } : {}),
      ...(Number.isSafeInteger(settings.max_output_tokens) && settings.max_output_tokens > 0
        ? { max_output_tokens: settings.max_output_tokens } : {}),
    };
  };
  if (main) profiles.push(seed(false, main));
  if (lite) profiles.push(seed(true, lite));
  const background = lite && settings.fast_enabled !== false && settings.fast_enabled !== 'false' ? 'lite' : '';
  return {
    enabled: false, profiles,
    assignments: {
      main: main ? 'main' : '', subagent: '', background,
      review: background || (main ? 'main' : ''), title: '', compact: '',
    },
  };
}

/** Empty subagent follows the actual parent turn, not the global default.
 * Other empty purpose bindings resolve through the background default. */
export function getAssignedModelProfile(config, purpose = 'main') {
  const settings = config?.model_profiles;
  if (!settings?.enabled) return null;
  const { assignments, profiles } = settings;
  if (purpose === 'subagent' && !assignments.subagent) return null;
  const id = assignments[purpose] || assignments.background || assignments.main;
  const profile = profiles.find(candidate => candidate.id === id);
  if (!profile) throw new Error(`Unknown profile for ${purpose}`);
  return profile;
}

export function profileRequestEffort(profile) {
  // Keep Off visible in settings, but use the provider's omission path on the wire.
  return profile.reasoning === 'off' && profile.reasoning_send_disabled === false ? 'auto' : profile.reasoning ?? 'auto';
}

export function modelProfileRequestOptions(profile) {
  return {
    model: profile.model,
    reasoningEffort: profileRequestEffort(profile),
    ...(profile.reasoning_parameter ? { reasoningParameter: profile.reasoning_parameter } : {}),
    ...(profile.timeout_ms ? { timeoutMs: profile.timeout_ms } : {}),
    ...(Number.isSafeInteger(profile.max_retries) ? { maxRetries: profile.max_retries } : {}),
    ...(profile.max_output_tokens ? { maxTokens: profile.max_output_tokens } : {}),
  };
}

// An unconfigured background profile inherits the gateway defaults, even
// when the current session has already projected a different main profile.
export function gatewayRequestDefaults(config) {
  return config[LEGACY_LIMITS] ?? {
    timeoutMs: config.gateway?.timeout_ms || 1800000,
    maxRetries: config.gateway?.max_retries ?? 2,
  };
}

function resolveConnection(config, profile) {
  const id = profile.connection_id || 'legacy';
  if (id === 'legacy') return config[LEGACY] ?? {
    sdkProvider: config.sdk?.provider, baseUrl: config.gateway?.base_url, apiKey: config.gateway?.api_key,
  };
  const connection = config.model_profiles?.connections?.find(item => item.id === id);
  if (!connection) throw new Error('Unknown profile connection');
  return { sdkProvider: connection.protocol, baseUrl: connection.base_url, apiKey: connection.api_key ?? '' };
}

export function resolveModelProfileRequest(config, profile, purpose) {
  const override = ['title', 'compact'].includes(purpose) ? config.runtime?.reasoningOverrides?.background : undefined;
  return { ...resolveConnection(config, profile), ...modelProfileRequestOptions(override ? { ...profile, reasoning: override } : profile) };
}

export function profileReasoningFields(reasoning, sendDisabled = true) {
  return {
    reasoning_enabled: reasoning !== 'off',
    reasoning_auto: reasoning === 'auto',
    reasoning_send_disabled: reasoning === 'off' && sendDisabled,
    reasoning_effort: reasoning === 'auto' || reasoning === 'off' ? 'high' : reasoning,
  };
}

/** Project onto the existing runtime fields without changing stored defaults.
 * The rest of the runtime (including budget and image handling) can then use
 * the same code for a session, a worker, or an explicit CLI --fast turn. */
export function resolveProfileConfig(config, purpose = 'main') {
  const profile = getAssignedModelProfile(config, purpose);
  const override = config.runtime?.reasoningOverrides?.[purpose];
  if (!profile) {
    // Following the parent model inherits its connection and profile default,
    // not the main-session composer's separate temporary reasoning override.
    const parentProfile = purpose === 'subagent' && config.model_profiles?.enabled
      ? config.model_profiles.profiles.find(item => item.id === config.runtime?.model_profile_id)
        || getAssignedModelProfile(config, 'main')
      : null;
    const reasoning = override ?? parentProfile?.reasoning;
    return reasoning ? { ...config, model: { ...config.model, ...profileReasoningFields(reasoning, parentProfile?.reasoning_send_disabled) } } : config;
  }
  const connection = resolveConnection(config, profile);
  const legacyContext = Object.hasOwn(config, LEGACY_CONTEXT) ? config[LEGACY_CONTEXT] : config.model?.max_context_tokens;
  return {
    ...config,
    [LEGACY_CONTEXT]: legacyContext,
    [LEGACY_LIMITS]: gatewayRequestDefaults(config),
    [LEGACY]: config[LEGACY] ?? resolveConnection(config, {}),
    sdk: { ...config.sdk, provider: connection.sdkProvider },
    model: {
      ...config.model,
      name: profile.model,
      ...profileReasoningFields(override ?? profile.reasoning ?? 'auto', profile.reasoning_send_disabled),
      vision: profile.vision ?? config.model?.vision ?? true,
      max_context_tokens: profile.max_context_tokens ?? legacyContext,
      max_output_tokens: profile.max_output_tokens ?? null,
    },
    gateway: {
      ...config.gateway,
      base_url: connection.baseUrl,
      api_key: connection.apiKey,
      timeout_ms: profile.timeout_ms ?? config.gateway?.timeout_ms,
      ...(Number.isSafeInteger(profile.max_retries) ? { max_retries: profile.max_retries } : {}),
    },
    runtime: { ...config.runtime, model_profile_id: profile.id, use_fast_model: false },
  };
}

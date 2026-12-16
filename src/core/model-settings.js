import { getAssignedModelProfile, profileRequestEffort, resolveModelProfileRequest } from './model-profiles.js';
import { resolveConfiguredReasoningEffort } from './provider/reasoning-effort.js';

export function getEnabledFastModel(config) {
  if (config?.model_profiles?.enabled) return getAssignedModelProfile(config, 'background').model;
  const settings = config?.model;
  if (settings?.fast_enabled === false || settings?.fast_enabled === 'false') return '';
  return String(settings?.fast_name || settings?.lite_name || '').trim();
}

export function resolveModelReasoningEffort(config, useFastModel = config?.runtime?.use_fast_model) {
  if (config?.model_profiles?.enabled && (useFastModel || !config.runtime?.model_profile_id)) {
    return profileRequestEffort(getAssignedModelProfile(config, useFastModel ? 'background' : 'main'));
  }
  const settings = config?.model || {};
  if (useFastModel && getEnabledFastModel(config)) {
    return resolveConfiguredReasoningEffort({
      enabled: settings.fast_reasoning_enabled,
      auto: settings.fast_reasoning_auto ?? true,
      effort: settings.fast_reasoning_effort,
      sendDisabled: settings.fast_reasoning_send_disabled ?? false,
    });
  }
  return resolveConfiguredReasoningEffort({
    enabled: settings.reasoning_enabled,
    auto: settings.reasoning_auto,
    effort: settings.reasoning_effort,
    sendDisabled: settings.reasoning_send_disabled,
  });
}

export function resolveModelReasoningOptions(config) {
  const options = { reasoningEffort: resolveModelReasoningEffort(config) };
  if (config?.model_profiles?.enabled) {
    const runtime = config.runtime;
    const profile = runtime?.model_profile_id && !runtime.use_fast_model
      ? config.model_profiles.profiles.find(item => item.id === runtime.model_profile_id)
      : getAssignedModelProfile(config, runtime?.use_fast_model ? 'background' : 'main');
    if (profile?.reasoning_parameter) options.reasoningParameter = profile.reasoning_parameter;
  }
  return options;
}

export const DEFAULT_LITE_TIMEOUT_MS = 60000;
export const MIN_LITE_TIMEOUT_MS = 1000;
export const MAX_LITE_TIMEOUT_MS = 1800000;

export function resolveLiteTimeoutMs(config) {
  const parsed = Number(config?.model?.fast_timeout_ms);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_LITE_TIMEOUT_MS;
  return Math.min(MAX_LITE_TIMEOUT_MS, Math.max(MIN_LITE_TIMEOUT_MS, Math.floor(parsed)));
}

export function resolveModelTimeoutMs(config) {
  if (config?.model_profiles?.enabled && (!config.runtime?.model_profile_id || config.runtime.use_fast_model)) {
    const profile = getAssignedModelProfile(config, config.runtime?.use_fast_model ? 'background' : 'main');
    return profile.timeout_ms ?? config.gateway?.timeout_ms ?? 1800000;
  }
  return config?.runtime?.use_fast_model && getEnabledFastModel(config)
    ? resolveLiteTimeoutMs(config)
    : config?.gateway?.timeout_ms || 1800000;
}

export function resolveAuxiliaryModel(config, purpose = 'background') {
  const profile = getAssignedModelProfile(config, purpose);
  if (profile) return resolveModelProfileRequest(config, profile, purpose);
  const fastModel = getEnabledFastModel(config);
  return {
    model: fastModel || String(config?.model?.name || '').trim(),
    reasoningEffort: resolveModelReasoningEffort(config, Boolean(fastModel)),
    ...(fastModel ? { timeoutMs: resolveLiteTimeoutMs(config) } : {}),
  };
}

// Planning and spec prompts previously relied on the gateway's own defaults.
// Respect the selected profile there too, without changing legacy payloads.
export function resolvePlanningOptions(config) {
  if (!config?.model_profiles?.enabled) return {};
  return {
    ...resolveModelReasoningOptions(config),
    maxTokens: config.model?.max_output_tokens,
  };
}

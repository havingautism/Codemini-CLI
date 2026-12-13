import { resolveConfiguredReasoningEffort } from './provider/reasoning-effort.js';

export function getEnabledFastModel(config) {
  const settings = config?.model;
  if (settings?.fast_enabled === false || settings?.fast_enabled === 'false') return '';
  return String(settings?.fast_name || settings?.lite_name || '').trim();
}

export function resolveModelReasoningEffort(config, useFastModel = config?.runtime?.use_fast_model) {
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

export const DEFAULT_LITE_TIMEOUT_MS = 60000;
export const MIN_LITE_TIMEOUT_MS = 1000;
export const MAX_LITE_TIMEOUT_MS = 1800000;

export function resolveLiteTimeoutMs(config) {
  const parsed = Number(config?.model?.fast_timeout_ms);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_LITE_TIMEOUT_MS;
  return Math.min(MAX_LITE_TIMEOUT_MS, Math.max(MIN_LITE_TIMEOUT_MS, Math.floor(parsed)));
}

export function resolveModelTimeoutMs(config) {
  return config?.runtime?.use_fast_model && getEnabledFastModel(config)
    ? resolveLiteTimeoutMs(config)
    : config?.gateway?.timeout_ms || 1800000;
}

export function resolveAuxiliaryModel(config) {
  const fastModel = getEnabledFastModel(config);
  return {
    model: fastModel || String(config?.model?.name || '').trim(),
    reasoningEffort: resolveModelReasoningEffort(config, Boolean(fastModel)),
    ...(fastModel ? { timeoutMs: resolveLiteTimeoutMs(config) } : {}),
  };
}

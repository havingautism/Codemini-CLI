import { validateModelProfileSettings } from './model-profiles.js';
import { resolveLiteTimeoutMs } from './model-settings.js';
import { normalizeMaxOutputTokens } from './provider/output-limit.js';
import { normalizeExecutionMode } from './execution-mode.js';
import fs from 'node:fs/promises';
import { normalizeDistillationConfig } from './harness/distillation.js';
import { TASK_DECISION_ASSISTANT_AVAILABLE } from './harness/availability.js';
import { getConfigFilePath } from './paths.js';
import { atomicWriteUtf8 } from './atomic-write.js';
import { normalizeReplyLanguage } from './reply-language.js';
import { DEFAULT_BLOCKED_COMMAND_PATTERNS, normalizeShellName } from './shell-profile.js';
import { MEMORY_ALWAYS_ALLOW_TOOLS } from './constants.js';
import { normalizeReasoningAuto, normalizeReasoningEffort } from './provider/reasoning-effort.js';
import { normalizeSkillContexts } from './skill-contexts.js';
import { normalizeSandboxMode, normalizeSandboxPowerShellVersion } from './sandbox-policy.js';
import { normalizeSandboxBackend } from './sandbox-probe.js';
import { resolveBrowserConfig } from './browser/schema.js';

function normalizeUiLanguage(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw) return 'zh';
  if (['en', 'en-us', 'en_us', 'english'].includes(raw)) return 'en';
  if (['zh', 'zh-cn', 'zh_cn', 'cn', 'chinese'].includes(raw)) return 'zh';
  return 'zh';
}

const DEFAULT_CONFIG = {
  sdk: {
    provider: 'openai-compatible'
  },
  gateway: {
    base_url: 'http://127.0.0.1:8000/v1',
    api_key: '',
    timeout_ms: 1800000,
    max_retries: 2
  },
  model: {
    name: 'gpt-4.1-mini',
    fast_name: '',
    fast_enabled: null,
    fast_vision: null,
    fast_reasoning_enabled: true,
    fast_reasoning_auto: true,
    fast_reasoning_effort: 'low',
    fast_reasoning_send_disabled: false,
    fast_timeout_ms: 60000,
    vision: true,
    reasoning_enabled: true,
    reasoning_auto: false,
    reasoning_send_disabled: true,
    reasoning_effort: 'high',
    max_context_tokens: 202752,
    max_output_tokens: null
  },
  context: {
    max_tokens: 32000,
    auto_compact: true,
    // Unset buffer uses reserve_share / reserve_min (opencode ceiling:
    // window minus max(16k, 15% of the window)).
    hard_limit_pct: 98,
    reserve_share: 0.15,
    reserve_min: 16000,
    compact_target_ratio: 0.6,
    prune_protect_tokens: 40000,
    prune_protect_turns: 2,
    prune_minimum: 20000,
    prune_minimum_pct: 0.1,
    summary_keep_tokens: 15000,
    summary_keep_tokens_aggressive: 4000,
    tool_result_max_chars: 12000,
    read_file_default_lines: 2000,
    read_file_max_chars: 51200,
    prompt_budget_audit: false,
    prompt_request_audit: false,
    microcompact_enabled: true,
    microcompact_keep_recent: 5,
    aggressive_tool_prune_beta: false,
    aggressive_tool_prune_keep_recent: 3,
    aggressive_tool_prune_trigger_extra: 2,
    aggressive_tool_prune_summary_head: 600,
    aggressive_tool_prune_summary_tail: 240,
    project_context_enabled: true,
    project_instructions_enabled: true,
    project_instructions_max_chars: 12000
  },
  execution: {
    mode: 'normal',
    // Review is the default; auto and full_access require explicit configuration.
    approval_mode: 'review',
    max_steps: 500,
    incomplete_retries: 3,
    // Same tool + identical arguments 3 times in a row (opencode doom_loop):
    // ask | allow | deny. Without a person to ask, "ask" refuses the call.
    // Deprecated fallback: prefer permission.doom_loop.
    doom_loop: 'ask',
    // Compatibility allow-list for read tools. Deprecated: prefer a permission block.
    always_allow_tools: [
      'read',
      'search_code',
      'list_background_tasks',
      'get_background_task',
      ...MEMORY_ALWAYS_ALLOW_TOOLS
    ]
  },
  tools: {
    max_parallel_calls: 10,
    syntax_diagnostics: true
  },
  shell: {
    default: 'bash',
    timeout_ms: 1800000
  },
  ui: {
    language: 'zh',
    reply_language: 'zh'
  },
  memory: {
    enabled: true,
    auto_write: true,
    auto_capture: true,
    inject_on_session_start: true,
    auto_dream_threshold: 10,
    max_items_per_scope: 12,
    max_prompt_chars: 4000,
    max_user_chars: 1375,
    max_global_chars: 2200,
    max_project_chars: 2200,
    project_binding: 'path-or-alias',
    retrieval: {
      enabled: true,
      adapter: 'fts5',
      mode: 'fts',
      turn_limit: 5,
      tool_limit: 3,
      turn_top_k: 5,
      failure_top_k: 3,
      min_score: 0.6,
      max_tokens: 1000,
      query_expansion: true
    },
    recovery: {
      max_tokens: 500
    },
    experience: {
      enabled: true,
      capture_failures: true,
      writeback_on_recovery: true,
      require_recovery: true,
      require_verification: true,
      legacy_error_capture: false,
      max_attempts_per_episode: 6
    },
    writeback: {
      enabled: true,
      idle_delay_ms: 1500
    },
    lifecycle: {
      enabled: true,
      staleness_review: true,
      consolidation: true
    },
    bootstrap: {
      enabled: true,
      max_tokens: 600
    },
    index: {
      rebuild_on_corruption: true,
      substring_fallback: true
    },
    background_review: {
      enabled: true,
      on_start: true,
      after_turn: true,
      max_sessions_per_run: 3,
      idle_delay_ms: 1500,
      min_session_idle_ms: 30000,
      max_input_chars: 12000,
      lease_ms: 120000
    }
  },
  soul: {
    coding: 'Default',
    daily: 'Default',
    custom_path: ''
  },
  web: {
    search_enabled: true,
    search_provider: 'bing_rss',
    search_api_key: '',
    tavily_api_key: '',
    exa_api_key: '',
    firecrawl_api_key: ''
  },
  webui: {
    terminal_enabled: true,
    sidebar: {
      active_project_dirs: []
    }
  },
  crew: {
    max_workers: 4
  },
  harness: {
    enabled: false,
    distillation: normalizeDistillationConfig(),
    mode: 'shadow',
    decision_mode: 'advisory',
    provider: 'rules',
    timeout_ms: 1500,
    providers: {
      jev: { enabled: false, base_url: '', api_key: '', model: '' },
      laya: { enabled: false, base_url: 'http://127.0.0.1:8765', model: '' }
    },
    policy: {
      finish_probability: 0.98,
      retry_probability: 0.70,
      missing_info_probability: 0.55,
    abstain_max_probability: 0.60,
    abstain_margin: 0.15,
    context_keep_probability: 0.70,
    completion_probability: 0.90,
    route_min_probability: 0.55,
    route_min_margin: 0.12
    },
    rollout: {
      enabled: false,
      percentage: 0,
      risk_tiers: ['low'],
      projects: [],
      sessions: [],
      salt: 'harness-v1'
    }
  },
  jev: {
    enabled: false,
    api_key: '',
    model: 'jev-latest'
  },
  policy: {
    safe_mode: true,
    no_review_allow_all_commands: false,
    shell_denies: [],
    allow_dangerous_commands: false,
    allowed_paths: [],
    command_allowlist: [],
    blocked_commands: [],
    blocked_path_patterns: [],
    blocked_command_patterns: [...DEFAULT_BLOCKED_COMMAND_PATTERNS]
  },
  // Cross-platform OS confinement (Seatbelt on macOS, Landlock/bubblewrap on Linux, srt-win on Windows).
  sandbox: {
    network: 'none',
    powershell_version: 'auto',
    enabled: 'auto',
    backend: 'auto',
    mode: 'workspace-write',
    workspace_root: ''
  },
  skills: {
    enabled: {},
    contexts: {}
  },
  browser: {
    channel: 'auto',
    executable_path: '',
    headless: true,
    snapshot_max_chars: 6000,
    timeout_ms: 30000,
    viewport_width: 1280,
    viewport_height: 800,
  },
  mcp: {
    servers: []
  }
};

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isInvalidConfigKey(key, parentPath) {
  // `prototype` is also a valid skill name. Only exempt the skill ID itself;
  // nested objects still receive the same prototype-pollution checks.
  if (key === 'prototype' && parentPath.length === 2
    && parentPath[0] === 'skills' && ['enabled', 'contexts'].includes(parentPath[1])) return false;
  return ['__proto__', 'constructor', 'prototype'].includes(key);
}

function validateConfigObject(value, keyPath = []) {
  if (!value || typeof value !== 'object') return;
  for (const [key, item] of Object.entries(value)) {
    if (isInvalidConfigKey(key, keyPath)) throw new Error(`Invalid configuration key: ${[...keyPath, key].join('.')}`);
    validateConfigObject(item, [...keyPath, key]);
  }
}

function deepMerge(base, extra, keyPath = []) {
  validateConfigObject(extra, keyPath);
  if (!isObject(base) || !isObject(extra)) {
    return extra;
  }
  const out = { ...base };
  for (const [k, v] of Object.entries(extra)) {
    if (Object.hasOwn(out, k)) {
      out[k] = deepMerge(out[k], v, [...keyPath, k]);
    } else {
      out[k] = v;
    }
  }
  return out;
}


const PERMISSION_EFFECTS = new Set(['ask', 'allow', 'deny']);

function normalizePermissionValue(value) {
  if (typeof value === 'string') {
    const effect = value.trim().toLowerCase();
    return PERMISSION_EFFECTS.has(effect) ? effect : undefined;
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      const effect = String(item || '').trim().toLowerCase();
      if (PERMISSION_EFFECTS.has(effect)) out[key] = effect;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return undefined;
}

function normalizePermissionConfig(permission) {
  if (permission == null) return undefined;
  if (Array.isArray(permission)) {
    return permission.filter((rule) => rule && typeof rule === 'object');
  }
  if (typeof permission !== 'object') return undefined;
  const out = {};
  for (const [key, value] of Object.entries(permission)) {
    const normalized = normalizePermissionValue(value);
    if (normalized !== undefined) out[key] = normalized;
  }
  return Object.keys(out).length ? out : undefined;
}

function uniqueStrings(items = []) {
  const out = [];
  const seen = new Set();
  for (const it of items) {
    const v = String(it || '').trim();
    if (!v || seen.has(v)) continue;
    seen.add(v);
    out.push(v);
  }
  return out;
}

function normalizedNumber(value, fallback, minimum = 0, { integer = false } = {}) {
  const parsed = Number(value);
  const finite = Number.isFinite(parsed) ? parsed : fallback;
  const bounded = Math.max(minimum, finite);
  return integer ? Math.floor(bounded) : bounded;
}

let warnedLegacyPreflightTrigger = false;

function warnLegacyPreflightTrigger(value) {
  if (warnedLegacyPreflightTrigger) return;
  warnedLegacyPreflightTrigger = true;
  console.warn(
    `[codemini] context.preflight_trigger_pct (${value}) is deprecated and ignored; `
    + 'auto-compact now uses the context ceiling (window minus buffer, or max(16k, 15% of the window)).'
  );
}

function dropDeprecatedPreflightTrigger(context, { warn = false } = {}) {
  if (!context || !Object.prototype.hasOwnProperty.call(context, 'preflight_trigger_pct')) return;
  const legacy = Number(context.preflight_trigger_pct);
  if (warn && Number.isFinite(legacy) && legacy > 0) warnLegacyPreflightTrigger(legacy);
  delete context.preflight_trigger_pct;
}

/** Keep a valid opencode-style buffer ("15%" or a token count); otherwise unset. */
function normalizeContextBuffer(value) {
  if (value == null) return undefined;
  if (typeof value === 'string') {
    const raw = value.trim();
    if (!raw) return undefined;
    if (/^([1-9]\d?(?:\.\d+)?)%$/.test(raw)) return raw;
    if (/^\d+$/.test(raw)) return Number(raw);
    return undefined;
  }
  const tokens = Number(value);
  if (!Number.isFinite(tokens) || tokens < 0) return undefined;
  return Math.round(tokens);
}

function normalizePolicyLists(config) {
  const next = structuredClone(config);
  next.sdk = next.sdk || {};
  next.sdk.provider = ['openai-compatible', 'anthropic'].includes(String(next.sdk.provider || '').toLowerCase())
    ? String(next.sdk.provider).toLowerCase()
    : 'openai-compatible';
  next.shell = next.shell || {};
  next.shell.default = normalizeShellName(next.shell.default);
  next.execution = next.execution || {};
  if (next.model_profiles != null) next.model_profiles = validateModelProfileSettings(next.model_profiles, next.sdk?.provider);
  next.model = next.model || {};
  if (typeof next.model.lite_name === 'string') {
    if (!next.model.fast_name) next.model.fast_name = next.model.lite_name;
    delete next.model.lite_name;
  }
  next.model.name = String(next.model.name || DEFAULT_CONFIG.model.name).trim() || DEFAULT_CONFIG.model.name;
  next.model.fast_name = String(next.model.fast_name || '').trim();
  next.model.vision = next.model.vision !== false && next.model.vision !== 'false';
  next.model.fast_enabled = next.model.fast_enabled == null ? Boolean(next.model.fast_name)
    : next.model.fast_enabled === true || next.model.fast_enabled === 'true';
  next.model.fast_vision = next.model.fast_vision == null ? next.model.vision
    : next.model.fast_vision !== false && next.model.fast_vision !== 'false';
  next.model.fast_reasoning_enabled = next.model.fast_reasoning_enabled !== false && next.model.fast_reasoning_enabled !== 'false';
  next.model.fast_reasoning_auto = normalizeReasoningAuto(next.model.fast_reasoning_auto);
  next.model.fast_reasoning_effort = normalizeReasoningEffort(next.model.fast_reasoning_effort);
  next.model.fast_reasoning_send_disabled = next.model.fast_reasoning_send_disabled === true || next.model.fast_reasoning_send_disabled === 'true';
  next.model.fast_timeout_ms = resolveLiteTimeoutMs(next);
  next.model.reasoning_send_disabled = next.model.reasoning_send_disabled !== false && next.model.reasoning_send_disabled !== 'false';
  const legacyReasoningOff = String(next.model.reasoning_effort || '').trim().toLowerCase() === 'off';
  next.model.reasoning_enabled = legacyReasoningOff
    ? false
    : next.model.reasoning_enabled !== false && next.model.reasoning_enabled !== 'false';
  // A stored "auto" effort is the old slider stop. The auto switch now defaults off,
  // and an unspecified or legacy auto effort falls back to high.
  next.model.max_output_tokens = normalizeMaxOutputTokens(next.model.max_output_tokens) ?? null;
  next.model.reasoning_auto = normalizeReasoningAuto(next.model.reasoning_auto);
  next.model.reasoning_effort = normalizeReasoningEffort(next.model.reasoning_effort);
  const rawApprovalMode = String(next.execution.approval_mode || '').toLowerCase().replace(/-/g, '_');
  // plan / spec / coding are historical aliases for the Coding mode value "code".
  next.execution.mode = normalizeExecutionMode(next.execution.mode);
  next.execution.approval_mode = ['review', 'auto', 'full_access'].includes(rawApprovalMode)
    ? rawApprovalMode
    : 'review';
  const rawDoomLoop = String(next.execution.doom_loop ?? 'ask').trim().toLowerCase();
  next.execution.doom_loop = ['ask', 'allow', 'deny'].includes(rawDoomLoop) ? rawDoomLoop : 'ask';
  if (next.permission != null) {
    next.permission = normalizePermissionConfig(next.permission);
  }
  if (Array.isArray(next.permissions)) {
    next.permissions = next.permissions.filter((rule) => rule && typeof rule === 'object');
  }
  delete next.execution.plan_execution_model;
  const rawTools = Array.isArray(next.execution.always_allow_tools)
    ? next.execution.always_allow_tools
    : [];
  next.execution.always_allow_tools = uniqueStrings(
    [
      'read',
      'search_code',
      'list_background_tasks',
      'get_background_task',
      ...MEMORY_ALWAYS_ALLOW_TOOLS,
      ...rawTools
    ].filter((name) => String(name) !== 'list_files')
      .filter((name) => !['begin_write', 'write_chunk', 'commit_write', 'abort_write'].includes(String(name)))
      .filter((name) => !['edit', 'create', 'write', 'apply_patch', 'delete', 'run', 'stop_background_task'].includes(String(name)))
  );
  next.ui = next.ui || {};
  next.ui.language = normalizeUiLanguage(next.ui.language);
  next.ui.reply_language = normalizeReplyLanguage(next.ui.reply_language);
  next.skills = next.skills || {};
  next.skills.enabled = isObject(next.skills.enabled) ? next.skills.enabled : {};
  const rawContexts = isObject(next.skills.contexts) ? next.skills.contexts : {};
  next.skills.contexts = Object.fromEntries(
    Object.entries(rawContexts).map(([name, value]) => [name, normalizeSkillContexts(value)])
  );
  delete next.skills.applicability;
  next.mcp = next.mcp || {};
  next.mcp.servers = Array.isArray(next.mcp.servers)
    ? next.mcp.servers.filter((server) => isObject(server))
    : [];
  next.memory = next.memory || {};
  // Master switch (default on): false turns both engines fully off.
  next.memory.enabled = next.memory.enabled !== false;
  next.memory.auto_write = next.memory.auto_write !== false;
  next.memory.auto_capture = next.memory.auto_capture !== false;
  next.memory.inject_on_session_start = next.memory.inject_on_session_start !== false;
  next.memory.bootstrap = next.memory.bootstrap || {};
  next.memory.bootstrap.enabled = next.memory.bootstrap.enabled == null
    ? next.memory.inject_on_session_start
    : next.memory.bootstrap.enabled !== false;
  next.memory.inject_on_session_start = next.memory.bootstrap.enabled;
  next.memory.bootstrap.max_tokens = normalizedNumber(next.memory.bootstrap.max_tokens, 600, 80, { integer: true });
  next.memory.max_items_per_scope = Math.max(1, Number(next.memory.max_items_per_scope || 12));
  next.memory.auto_dream_threshold = Number(next.memory.auto_dream_threshold ?? 10);
  next.memory.max_prompt_chars = Math.max(200, Number(next.memory.max_prompt_chars || 4000));
  next.memory.max_user_chars = Math.max(80, Number(next.memory.max_user_chars || 1375));
  next.memory.max_global_chars = Math.max(80, Number(next.memory.max_global_chars || 2200));
  next.memory.max_project_chars = Math.max(80, Number(next.memory.max_project_chars || 2200));
  next.memory.project_binding = ['path', 'alias', 'path-or-alias'].includes(String(next.memory.project_binding || ''))
    ? String(next.memory.project_binding)
    : 'path-or-alias';
  delete next.memory.engine;
  next.memory.sqlite = next.memory.sqlite || {};
  next.memory.sqlite.path = typeof next.memory.sqlite.path === 'string' ? next.memory.sqlite.path : '';
  next.memory.sqlite.llm_reflection = next.memory.sqlite.llm_reflection === true;
  next.memory.sqlite.llm_index_aliases = next.memory.sqlite.llm_index_aliases !== false;
  next.memory.sqlite.auto_migrate = next.memory.sqlite.auto_migrate !== false;
  delete next.memory.sqlite.vector_extension;
  delete next.memory.sqlite.vector_extension_path;
  next.memory.retrieval = next.memory.retrieval || {};
  next.memory.retrieval.enabled = next.memory.retrieval.enabled !== false;
  next.memory.retrieval.adapter = ['fts5', 'fallback'].includes(String(next.memory.retrieval.adapter || ''))
    ? String(next.memory.retrieval.adapter)
    : 'fts5';
  next.memory.retrieval.mode = 'fts';
  next.memory.retrieval.turn_top_k = Math.max(1, Math.min(10, Number(
    next.memory.retrieval.turn_top_k || next.memory.retrieval.turn_limit || 5
  )));
  next.memory.retrieval.failure_top_k = Math.max(1, Math.min(10, Number(
    next.memory.retrieval.failure_top_k || next.memory.retrieval.tool_limit || 3
  )));
  next.memory.retrieval.turn_limit = next.memory.retrieval.turn_top_k;
  next.memory.retrieval.tool_limit = next.memory.retrieval.failure_top_k;
  next.memory.retrieval.min_score = Math.max(0, Math.min(1, Number(next.memory.retrieval.min_score ?? 0.6)));
  next.memory.retrieval.max_tokens = normalizedNumber(next.memory.retrieval.max_tokens, 1000, 80, { integer: true });
  next.memory.retrieval.query_expansion = next.memory.retrieval.query_expansion !== false;
  next.memory.recovery = next.memory.recovery || {};
  next.memory.recovery.max_tokens = normalizedNumber(next.memory.recovery.max_tokens, 500, 80, { integer: true });
  next.memory.experience = next.memory.experience || {};
  next.memory.experience.enabled = next.memory.experience.enabled !== false;
  next.memory.experience.capture_failures = next.memory.experience.capture_failures !== false;
  next.memory.experience.writeback_on_recovery = next.memory.experience.writeback_on_recovery !== false;
  next.memory.experience.require_recovery = next.memory.experience.require_recovery !== false;
  next.memory.experience.require_verification = next.memory.experience.require_verification !== false;
  next.memory.experience.legacy_error_capture = next.memory.experience.legacy_error_capture === true;
  next.memory.experience.max_attempts_per_episode = Math.max(1, Number(next.memory.experience.max_attempts_per_episode || 6));
  next.memory.index = next.memory.index || {};
  next.memory.index.rebuild_on_corruption = next.memory.index.rebuild_on_corruption !== false;
  next.memory.index.substring_fallback = next.memory.index.substring_fallback !== false;
  next.memory.writeback = next.memory.writeback || {};
  next.memory.writeback.enabled = next.memory.writeback.enabled !== false;
  next.memory.writeback.idle_delay_ms = Math.max(0, Number(next.memory.writeback.idle_delay_ms ?? next.memory.background_review?.idle_delay_ms ?? 1500));
  next.memory.lifecycle = next.memory.lifecycle || {};
  next.memory.lifecycle.enabled = next.memory.lifecycle.enabled !== false;
  next.memory.lifecycle.staleness_review = next.memory.lifecycle.staleness_review !== false;
  next.memory.lifecycle.consolidation = next.memory.lifecycle.consolidation !== false;
  delete next.memory.embedding;
  next.memory.background_review = next.memory.background_review || {};
  next.memory.background_review.enabled = next.memory.background_review.enabled !== false;
  next.memory.background_review.on_start = next.memory.background_review.on_start !== false;
  next.memory.background_review.after_turn = next.memory.background_review.after_turn !== false;
  next.memory.background_review.max_sessions_per_run = Math.max(1, Number(next.memory.background_review.max_sessions_per_run || 3));
  next.memory.background_review.idle_delay_ms = Math.max(0, Number(next.memory.background_review.idle_delay_ms ?? 1500));
  next.memory.background_review.min_session_idle_ms = Math.max(0, Number(next.memory.background_review.min_session_idle_ms ?? 30000));
  next.memory.background_review.max_input_chars = Math.max(2000, Number(next.memory.background_review.max_input_chars || 12000));
  next.memory.background_review.lease_ms = Math.max(30000, Number(next.memory.background_review.lease_ms || 120000));
  next.context = next.context || {};
  dropDeprecatedPreflightTrigger(next.context, { warn: true });
  next.context.auto_compact = next.context.auto_compact !== false;
  const buffer = normalizeContextBuffer(next.context.buffer);
  if (buffer === undefined) delete next.context.buffer;
  else next.context.buffer = buffer;
  next.context.prompt_budget_audit = next.context.prompt_budget_audit === true;
  next.context.prompt_request_audit = next.context.prompt_request_audit === true;
  next.context.aggressive_tool_prune_beta = next.context.aggressive_tool_prune_beta === true;
  next.context.aggressive_tool_prune_keep_recent = normalizedNumber(
    next.context.aggressive_tool_prune_keep_recent,
    DEFAULT_CONFIG.context.aggressive_tool_prune_keep_recent,
    1,
    { integer: true }
  );
  next.context.aggressive_tool_prune_trigger_extra = normalizedNumber(
    next.context.aggressive_tool_prune_trigger_extra,
    DEFAULT_CONFIG.context.aggressive_tool_prune_trigger_extra,
    0,
    { integer: true }
  );
  next.context.aggressive_tool_prune_summary_head = normalizedNumber(
    next.context.aggressive_tool_prune_summary_head,
    DEFAULT_CONFIG.context.aggressive_tool_prune_summary_head,
    80,
    { integer: true }
  );
  next.context.aggressive_tool_prune_summary_tail = normalizedNumber(
    next.context.aggressive_tool_prune_summary_tail,
    DEFAULT_CONFIG.context.aggressive_tool_prune_summary_tail,
    0,
    { integer: true }
  );
  next.context.project_context_enabled = next.context.project_context_enabled !== false;
  next.web = next.web || {};
  next.web.search_enabled = next.web.search_enabled !== false;
  const rawSearchProvider = String(next.web.search_provider || '').trim().toLowerCase().replace(/[-\s]+/g, '_');
  next.web.search_provider = ['bing_rss', 'bing', 'tavily', 'exa', 'firecrawl'].includes(rawSearchProvider)
    ? (rawSearchProvider === 'bing' ? 'bing_rss' : rawSearchProvider)
    : 'bing_rss';
  next.web.search_api_key = String(next.web.search_api_key || '').trim();
  next.web.tavily_api_key = String(next.web.tavily_api_key || '').trim();
  next.web.exa_api_key = String(next.web.exa_api_key || '').trim();
  next.web.firecrawl_api_key = String(next.web.firecrawl_api_key || '').trim();
  next.webui = next.webui || {};
  next.webui.sidebar = next.webui.sidebar || {};
  next.webui.sidebar.active_project_dirs = uniqueStrings(
    Array.isArray(next.webui.sidebar.active_project_dirs) ? next.webui.sidebar.active_project_dirs : []
  );
  next.policy = next.policy || {};
  next.policy.no_review_allow_all_commands = next.policy.no_review_allow_all_commands === true;
  next.policy.shell_denies = uniqueStrings(
    Array.isArray(next.policy.shell_denies) ? next.policy.shell_denies : []
  );
  next.policy.command_allowlist = uniqueStrings(
    Array.isArray(next.policy.command_allowlist) ? next.policy.command_allowlist : []
  );
  next.policy.allowed_paths = uniqueStrings(
    Array.isArray(next.policy.allowed_paths) ? next.policy.allowed_paths : []
  );
  next.policy.blocked_commands = uniqueStrings(
    Array.isArray(next.policy.blocked_commands) ? next.policy.blocked_commands : []
  );
  next.policy.blocked_path_patterns = uniqueStrings(
    Array.isArray(next.policy.blocked_path_patterns) ? next.policy.blocked_path_patterns : []
  );
  next.sandbox = next.sandbox || {};
  const enabledRaw = next.sandbox.enabled;
  if (enabledRaw === true || enabledRaw === false) {
    next.sandbox.enabled = enabledRaw;
  } else {
    const enabledStr = String(enabledRaw ?? 'auto').trim().toLowerCase();
    next.sandbox.enabled = ['true', 'on', 'always', 'false', 'off', 'never', 'auto'].includes(enabledStr)
      ? (enabledStr === 'true' || enabledStr === 'on' || enabledStr === 'always'
        ? true
        : enabledStr === 'false' || enabledStr === 'off' || enabledStr === 'never'
          ? false
          : 'auto')
      : 'auto';
  }
  next.sandbox.mode = normalizeSandboxMode(next.sandbox.mode);
  next.sandbox.powershell_version = normalizeSandboxPowerShellVersion(next.sandbox.powershell_version);
  next.sandbox.backend = normalizeSandboxBackend(next.sandbox.backend);
  next.sandbox.workspace_root = String(next.sandbox.workspace_root || '').trim();
  delete next.sandbox.image;
  delete next.sandbox.cpus;
  delete next.sandbox.memory_mb;
  next.crew = next.crew || {};
  next.crew.max_workers = Math.min(
    32,
    normalizedNumber(next.crew.max_workers, DEFAULT_CONFIG.crew.max_workers, 1, { integer: true }),
  );
  next.harness = next.harness || {};
  next.harness.distillation = normalizeDistillationConfig(next.harness.distillation);
  next.harness.enabled = TASK_DECISION_ASSISTANT_AVAILABLE && next.harness.enabled === true;
  next.harness.mode = String(next.harness.mode || 'shadow').trim().toLowerCase() === 'shadow'
    ? 'shadow'
    : 'shadow';
  const harnessProvider = String(next.harness.provider || 'rules').trim().toLowerCase();
  next.harness.provider = ['rules', 'jev', 'laya'].includes(harnessProvider) ? harnessProvider : 'rules';
  next.harness.decision_mode = String(next.harness.decision_mode || 'advisory').trim().toLowerCase() === 'external_authority'
    ? 'external_authority' : 'advisory';
  if (next.harness.decision_mode === 'external_authority' && !['jev', 'laya'].includes(next.harness.provider)) {
    next.harness.decision_mode = 'advisory';
  }
  next.harness.timeout_ms = normalizedNumber(next.harness.timeout_ms, 1500, 50, { integer: true });
  next.harness.providers = next.harness.providers && typeof next.harness.providers === 'object'
    ? next.harness.providers
    : {};
  for (const name of ['jev', 'laya']) {
    const provider = next.harness.providers[name] && typeof next.harness.providers[name] === 'object'
      ? next.harness.providers[name]
      : {};
    provider.enabled = provider.enabled === true;
    provider.base_url = String(provider.base_url || (name === 'laya' ? 'http://127.0.0.1:8765' : '')).trim();
    provider.api_key = String(provider.api_key || '').trim();
    provider.model = String(provider.model || '').trim();
    next.harness.providers[name] = provider;
  }
  next.harness.policy = next.harness.policy && typeof next.harness.policy === 'object'
    ? next.harness.policy
    : {};
  for (const [key, fallback] of Object.entries({
    finish_probability: 0.98,
    retry_probability: 0.70,
    missing_info_probability: 0.55,
    abstain_max_probability: 0.60,
    abstain_margin: 0.15,
    context_keep_probability: 0.70,
    completion_probability: 0.90,
    route_min_probability: 0.55,
    route_min_margin: 0.12,
  })) {
    next.harness.policy[key] = Math.max(0, Math.min(1, Number(next.harness.policy[key] ?? fallback)));
  }
  next.harness.rollout = next.harness.rollout && typeof next.harness.rollout === 'object' ? next.harness.rollout : {};
  next.harness.rollout.enabled = next.harness.rollout.enabled === true;
  next.harness.rollout.percentage = Math.max(0, Math.min(100, Number(next.harness.rollout.percentage ?? 0)));
  next.harness.rollout.risk_tiers = Array.isArray(next.harness.rollout.risk_tiers)
    ? next.harness.rollout.risk_tiers.map((item) => String(item).toLowerCase()).filter(Boolean)
    : ['low'];
  next.harness.rollout.projects = Array.isArray(next.harness.rollout.projects) ? next.harness.rollout.projects.map(String) : [];
  next.harness.rollout.sessions = Array.isArray(next.harness.rollout.sessions) ? next.harness.rollout.sessions.map(String) : [];
  next.harness.rollout.salt = String(next.harness.rollout.salt || 'harness-v1');
  next.jev = next.jev && typeof next.jev === 'object' ? next.jev : {};
  next.browser = resolveBrowserConfig(next);
  next.jev.enabled = next.jev.enabled === true || String(next.jev.enabled || '').toLowerCase() === 'true';
  next.jev.api_key = String(next.jev.api_key || '').trim();
  next.jev.model = String(next.jev.model || DEFAULT_CONFIG.jev.model).trim() || DEFAULT_CONFIG.jev.model;
  return next;
}

function getNested(obj, keyPath) {
  return keyPath.split('.').reduce((acc, k) => (acc && Object.hasOwn(acc, k) ? acc[k] : undefined), obj);
}

function parseValue(input) {
  if (typeof input !== 'string') return input;
  if (input === 'true') return true;
  if (input === 'false') return false;
  if (input === 'null') return null;
  if ((input.startsWith('[') && input.endsWith(']')) || (input.startsWith('{') && input.endsWith('}'))) {
    try {
      return JSON.parse(input);
    } catch {
      return input;
    }
  }
  if (!Number.isNaN(Number(input)) && input.trim() !== '') return Number(input);
  return input;
}

function setNested(obj, keyPath, rawValue) {
  const value = parseValue(rawValue);
  const parts = String(keyPath).split('.');
  if (parts.some((p, index) => !p || isInvalidConfigKey(p, parts.slice(0, index)))) throw new Error('Invalid configuration path');
  validateConfigObject(value, parts);
  let cursor = obj;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const p = parts[i];
    if (!isObject(cursor[p])) {
      cursor[p] = {};
    }
    cursor = cursor[p];
  }
  cursor[parts[parts.length - 1]] = value;
}

let cachedConfig = null;
let cachedConfigStat = null;

function migrateSoulConfig(parsed = {}) {
  const soul = parsed?.soul;
  if (!soul || typeof soul !== 'object') return parsed;
  const legacy = String(soul.preset || '').trim();
  if (!legacy) return parsed;
  const hasCoding = Object.prototype.hasOwnProperty.call(soul, 'coding');
  const hasDaily = Object.prototype.hasOwnProperty.call(soul, 'daily');
  if (!hasCoding) soul.coding = legacy;
  if (!hasDaily) soul.daily = legacy;
  return parsed;
}

export async function loadConfig() {
  return loadConfigAtPath(getConfigFilePath());
}

async function loadConfigAtPath(configPath) {
  const stat = await fs.stat(configPath).catch(() => null);
  const mtime = stat ? stat.mtimeMs : 0;
  const size = stat ? stat.size : 0;
  if (cachedConfig && cachedConfigStat && cachedConfigStat.path === configPath && cachedConfigStat.mtime === mtime && cachedConfigStat.size === size) {
    return structuredClone(cachedConfig);
  }
  let raw;
  try {
    raw = await fs.readFile(configPath, 'utf8');
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      throw new Error(`Failed to read configuration at ${configPath}; existing file was preserved.`, { cause: error });
    }
    const defaultConfig = normalizePolicyLists(structuredClone(DEFAULT_CONFIG));
    await saveConfigAtPath(configPath, defaultConfig);
    return defaultConfig;
  }
  let parsed;
  try {
    parsed = migrateSoulConfig(JSON.parse(raw));
  } catch (error) {
    throw new Error(`Failed to parse configuration at ${configPath}; existing file was preserved.`, { cause: error });
  }
  const config = normalizePolicyLists(deepMerge(DEFAULT_CONFIG, parsed));
  cachedConfig = config;
  cachedConfigStat = { path: configPath, mtime, size };
  return structuredClone(config);
}

async function backupValidConfig(configPath) {
  let raw;
  try {
    raw = await fs.readFile(configPath, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return;
    throw error;
  }
  try {
    JSON.parse(raw);
  } catch {
    return;
  }
  await atomicWriteUtf8(`${configPath}.bak`, raw);
}

export async function saveConfig(config) {
  return saveConfigAtPath(getConfigFilePath(), config);
}

async function saveConfigAtPath(configPath, config) {
  const toWrite = structuredClone(config);
  if (toWrite.model_profiles != null) toWrite.model_profiles = validateModelProfileSettings(toWrite.model_profiles, toWrite.sdk?.provider);
  if (isObject(toWrite.memory)) delete toWrite.memory.engine;
  if (toWrite?.execution && Object.prototype.hasOwnProperty.call(toWrite.execution, 'mode')) {
    toWrite.execution.mode = normalizeExecutionMode(toWrite.execution.mode);
  }
  if (toWrite?.context) dropDeprecatedPreflightTrigger(toWrite.context, { warn: true });
  await backupValidConfig(configPath);
  await atomicWriteUtf8(configPath, `${JSON.stringify(toWrite, null, 2)}\n`);
  cachedConfig = normalizePolicyLists(structuredClone(toWrite));
  const stat = await fs.stat(configPath).catch(() => null);
  cachedConfigStat = stat ? { path: configPath, mtime: stat.mtimeMs, size: stat.size } : null;
}

export async function setConfigValue(keyPath, value) {
  return setConfigValues([[keyPath, value]]);
}

export async function setConfigValues(entries) {
  const configPath = getConfigFilePath();
  const config = await loadConfigAtPath(configPath);
  for (const [keyPath, value] of entries) setNested(config, keyPath, value);
  await saveConfigAtPath(configPath, normalizePolicyLists(config));
}

export async function getConfigValue(keyPath) {
  const config = await loadConfig();
  return getNested(config, keyPath);
}

export async function resetConfig() {
  await saveConfig(structuredClone(DEFAULT_CONFIG));
}

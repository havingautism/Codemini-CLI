import path from 'node:path';

const positive = (value, fallback) => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : fallback);

/**
 * Settings that only the removed built-in client and `feishu serve` read.
 * Old configs may still carry them; `feishu run` names them once on stderr
 * and leaves the config file alone.
 */
export const RETIRED_FEISHU_KEYS = Object.freeze([
  'transport', 'transport_options', 'app_id', 'app_secret', 'domain', 'ws_url', 'insecure_tls',
  'allow_users', 'allow_chats', 'approvers', 'require_mention', 'thread_sessions', 'approval_timeout_s',
]);

export function retiredFeishuKeys(raw = {}) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return RETIRED_FEISHU_KEYS.filter((key) => Object.hasOwn(source, key));
}

/**
 * `feishu.*` settings with defaults. Kept out of DEFAULT_CONFIG so the desktop
 * and Web settings UIs are unaffected.
 */
export function normalizeFeishuConfig(raw = {}, { projectDir = '' } = {}) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const approvalMode = ['review', 'auto', 'full_access'].includes(source.approval_mode) ? source.approval_mode : 'auto';
  return {
    project_dir: path.resolve(String(projectDir || source.project_dir || process.cwd())),
    mode: String(source.mode || 'code'),
    // full_access is refused unless explicitly unlocked: anyone who can message
    // the bot would otherwise run commands with no review at all.
    approval_mode: approvalMode === 'full_access' && source.allow_full_access !== true ? 'auto' : approvalMode,
    idle_reset_hours: positive(source.idle_reset_hours, 24),
    max_concurrency: Math.max(1, Math.floor(positive(source.max_concurrency, 2))),
    max_message_chars: Math.max(500, Math.floor(positive(source.max_message_chars, 4000))),
    progress: source.progress !== false,
  };
}

export function parseFeishuKey(key) {
  const match = /^(p2p|group):([^:]+)(?::thread:(.+))?$/.exec(String(key || ''));
  if (!match) return null;
  return { kind: match[1], id: match[2], threadId: match[3] || '' };
}

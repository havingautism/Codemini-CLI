import path from 'node:path';
import { connectionHostFromWsUrl, normalizeFeishuDomain } from './endpoints.js';

const list = (value) => (Array.isArray(value) ? value : String(value || '').split(','))
  .map((item) => String(item).trim()).filter(Boolean);
const positive = (value, fallback) => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : fallback);

/**
 * `feishu.*` settings with defaults. Kept out of DEFAULT_CONFIG so the desktop
 * and Web settings UIs are unaffected until the feature graduates.
 */
export function normalizeFeishuConfig(raw = {}, { projectDir = '' } = {}) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const approvalMode = ['review', 'auto', 'full_access'].includes(source.approval_mode) ? source.approval_mode : 'auto';
  const domain = String(source.domain || '').trim();
  const wsUrl = String(source.ws_url || '').trim();
  if (domain) normalizeFeishuDomain(domain);
  if (wsUrl) connectionHostFromWsUrl(wsUrl);
  return {
    // Empty or "builtin" uses the built-in client. A module path keeps the external adapter.
    transport: String(source.transport || '').trim(),
    transport_options: source.transport_options && typeof source.transport_options === 'object' ? source.transport_options : {},
    app_id: String(source.app_id || '').trim(),
    app_secret: String(source.app_secret || '').trim(),
    domain,
    ws_url: wsUrl,
    insecure_tls: source.insecure_tls === true,
    project_dir: path.resolve(String(projectDir || source.project_dir || process.cwd())),
    mode: String(source.mode || 'code'),
    // full_access is refused unless explicitly unlocked: anyone who can message
    // the bot would otherwise run commands with no review at all.
    approval_mode: approvalMode === 'full_access' && source.allow_full_access !== true ? 'auto' : approvalMode,
    allow_users: list(source.allow_users),
    allow_chats: list(source.allow_chats),
    approvers: list(source.approvers),
    require_mention: source.require_mention !== false,
    thread_sessions: source.thread_sessions === true,
    idle_reset_hours: positive(source.idle_reset_hours, 24),
    approval_timeout_s: positive(source.approval_timeout_s, 600),
    max_concurrency: Math.max(1, Math.floor(positive(source.max_concurrency, 2))),
    max_message_chars: Math.max(500, Math.floor(positive(source.max_message_chars, 4000))),
    progress: source.progress !== false,
  };
}

/**
 * Conversation key for an inbound message: one session per p2p user, one per
 * group, optionally one per topic thread inside a group.
 */
export function feishuSessionKey(message, { threadSessions = false } = {}) {
  if (message.chatType === 'p2p') return `p2p:${message.senderId}`;
  const base = `group:${message.chatId}`;
  const thread = message.threadId || message.rootId || '';
  return threadSessions && thread ? `${base}:thread:${thread}` : base;
}

export function parseFeishuKey(key) {
  const match = /^(p2p|group):([^:]+)(?::thread:(.+))?$/.exec(String(key || ''));
  if (!match) return null;
  return { kind: match[1], id: match[2], threadId: match[3] || '' };
}

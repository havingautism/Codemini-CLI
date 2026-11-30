import { getGlobalDatabase } from '../sqlite-database.js';

const iso = (now) => new Date(now).toISOString();
const fromRow = (row) => (row ? {
  key: row.key,
  sessionId: row.session_id,
  projectDir: row.project_dir,
  chatId: row.chat_id,
  lastActiveAt: row.last_active_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
} : null);

export function getFeishuBinding(key) {
  return fromRow(getGlobalDatabase().prepare('SELECT * FROM feishu_bindings WHERE key = ?').get(String(key)));
}

/** Point a chat key at a Codemini session. Rebinding (rotation, /new) keeps created_at. */
export function saveFeishuBinding({ key, sessionId, projectDir, chatId = '' }, now = Date.now()) {
  getGlobalDatabase().prepare(`INSERT INTO feishu_bindings (key, session_id, project_dir, chat_id, last_active_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET session_id=excluded.session_id, project_dir=excluded.project_dir,
      chat_id=CASE WHEN excluded.chat_id <> '' THEN excluded.chat_id ELSE feishu_bindings.chat_id END,
      last_active_at=excluded.last_active_at, updated_at=excluded.updated_at`)
    .run(String(key), String(sessionId), String(projectDir), String(chatId || ''), iso(now), iso(now), iso(now));
  return getFeishuBinding(key);
}

export function touchFeishuBinding(key, now = Date.now()) {
  getGlobalDatabase().prepare('UPDATE feishu_bindings SET last_active_at = ? WHERE key = ?').run(iso(now), String(key));
}

export function listFeishuBindings() {
  return getGlobalDatabase().prepare('SELECT * FROM feishu_bindings ORDER BY last_active_at DESC').all().map(fromRow);
}

export function deleteFeishuBinding(key) {
  return getGlobalDatabase().prepare('DELETE FROM feishu_bindings WHERE key = ?').run(String(key)).changes > 0;
}

/** Feishu may redeliver an event; returns false when this message id was already handled. */
export function markFeishuMessageSeen(messageId, now = Date.now()) {
  if (!messageId) return true;
  return getGlobalDatabase().prepare('INSERT OR IGNORE INTO feishu_seen (message_id, seen_at) VALUES (?, ?)')
    .run(String(messageId), iso(now)).changes > 0;
}

export function pruneFeishuSeen(maxAgeMs = 3 * 24 * 3600 * 1000, now = Date.now()) {
  return getGlobalDatabase().prepare('DELETE FROM feishu_seen WHERE seen_at < ?').run(iso(now - maxAgeMs)).changes;
}

/** Single serve process per machine, same lease pattern as scheduled_worker. */
export function acquireFeishuWorker(owner, pid, now = Date.now(), leaseMs = 90000) {
  return Boolean(getGlobalDatabase().prepare(`INSERT INTO feishu_worker VALUES (1, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET owner_id=excluded.owner_id, pid=excluded.pid, lease_until=excluded.lease_until, heartbeat_at=excluded.heartbeat_at
    WHERE feishu_worker.lease_until <= ? OR feishu_worker.owner_id=excluded.owner_id`)
    .run(owner, pid, iso(now + leaseMs), iso(now), iso(now)).changes);
}

export function releaseFeishuWorker(owner) {
  getGlobalDatabase().prepare('DELETE FROM feishu_worker WHERE owner_id = ?').run(owner);
}

export function feishuWorkerStatus(now = Date.now()) {
  const row = getGlobalDatabase().prepare('SELECT * FROM feishu_worker WHERE id = 1').get();
  return row && row.lease_until > iso(now) ? { running: true, pid: row.pid, heartbeatAt: row.heartbeat_at } : { running: false };
}

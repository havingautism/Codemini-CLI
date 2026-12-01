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

import { getGlobalDatabase, transaction } from './sqlite-database.js';
import { ensureSessionMessageSearchIndex } from './session-message-search.js';

const lastSavedOriginals = new Map();
const lastSavedCounts = new Map();

function messageText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return String(content || '');
  return content.map((part) => typeof part === 'string' ? part : String(part?.text || '')).join('');
}

function parseJson(value, fallback) {
  try { return JSON.parse(value); } catch { return fallback; }
}

function forgetSessionMessageRefs(sessionId) {
  lastSavedOriginals.delete(sessionId);
  lastSavedCounts.delete(sessionId);
}

export function sessionMessageWriteStart(sessionId, messages = []) {
  const prev = lastSavedOriginals.get(sessionId) || [];
  let start = messages.length;
  for (let index = 0; index < messages.length; index += 1) {
    if (prev[index] !== messages[index]) {
      start = index;
      break;
    }
  }
  // ponytail: in-place tool meta can land on the last assistant after a later tool result was pushed.
  // Late tool:end after the next assistant:start would miss; rewrite that assistant too if it starts happening.
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === 'assistant') {
      start = Math.min(start, index);
      break;
    }
  }
  if (messages.length > 0) start = Math.min(start, messages.length - 1);
  return start;
}

export function rememberSessionMessageRefs(sessionId, messages = []) {
  lastSavedOriginals.set(sessionId, Array.isArray(messages) ? messages.slice() : []);
  lastSavedCounts.set(sessionId, Array.isArray(messages) ? messages.length : 0);
}

export function saveSessionToSqlite(session, { writeFrom = 0 } = {}) {
  const db = getGlobalDatabase();
  const { id, createdAt, updatedAt, title, projectDir = '', model = '', mode = '', messages = [], ...state } = session;
  const stateJson = JSON.stringify(state);
  const from = Math.max(0, Math.min(Number(writeFrom) || 0, messages.length));
  transaction(db, () => {
    db.prepare(`
      INSERT INTO sessions(id, created_at, updated_at, title, project_dir, model, mode, state_json, message_count)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        created_at = excluded.created_at,
        updated_at = excluded.updated_at,
        title = excluded.title,
        project_dir = excluded.project_dir,
        model = excluded.model,
        mode = excluded.mode,
        state_json = excluded.state_json,
        message_count = excluded.message_count
    `).run(id, createdAt, updatedAt, title, projectDir, model, mode, stateJson, messages.length);

    const upsert = db.prepare(`
      INSERT INTO session_messages(session_id, ordinal, role, content_text, payload_json)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(session_id, ordinal) DO UPDATE SET
        role = excluded.role,
        content_text = excluded.content_text,
        payload_json = excluded.payload_json
      WHERE session_messages.payload_json <> excluded.payload_json
    `);
    for (let ordinal = from; ordinal < messages.length; ordinal += 1) {
      const message = messages[ordinal];
      upsert.run(id, ordinal, String(message?.role || ''), messageText(message?.content), JSON.stringify(message));
    }
    const previousCount = lastSavedCounts.get(id);
    // Only trim the tail when the message list actually shrank; unknown previous
    // count (direct saves without rememberSessionMessageRefs) keeps the old
    // always-delete behavior to stay safe.
    if (previousCount === undefined || messages.length < previousCount) {
      db.prepare('DELETE FROM session_messages WHERE session_id = ? AND ordinal >= ?').run(id, messages.length);
    }
  });
  return session;
}

export function loadSessionFromSqlite(sessionId) {
  const db = getGlobalDatabase();
  const row = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId);
  if (!row) return null;
  const state = parseJson(row.state_json, {});
  const messages = db.prepare(`
    SELECT payload_json FROM session_messages WHERE session_id = ? ORDER BY ordinal
  `).all(sessionId).map((entry) => parseJson(entry.payload_json, null)).filter(Boolean);
  return {
    id: row.id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    title: row.title,
    ...(row.project_dir ? { projectDir: row.project_dir } : {}),
    ...(row.model ? { model: row.model } : {}),
    ...(row.mode ? { mode: row.mode } : {}),
    ...state,
    messages
  };
}

const NOT_FEISHU = 's.id NOT IN (SELECT session_id FROM feishu_sessions)';

// Independent of sidebar pagination. Read only metadata, never the transcript
// or the contents of a pending approval. Keep older unresolved runs visible.
export function listAgentActivity() {
  const db = getGlobalDatabase();
  const sessions = db.prepare(`
    WITH targets AS (
      SELECT id FROM (SELECT id FROM sessions WHERE message_count > 0 ORDER BY updated_at DESC LIMIT 150)
      UNION SELECT session_id FROM runtime_status WHERE status IN ('running','queued','waiting','waiting_approval','waiting_input')
      UNION SELECT session_id FROM session_goal_states WHERE json_extract(payload_json, '$.status') IN ('paused','exhausted','active')
      UNION SELECT session_id FROM scheduled_task_runs WHERE status IN ('running','needs_attention','queued')
      UNION SELECT session_id FROM (SELECT session_id FROM scheduled_task_runs ORDER BY created_at DESC LIMIT 100)
    )
    SELECT s.id, s.title, s.project_dir AS projectDir, s.mode, s.updated_at AS updatedAt,
      r.status, r.updated_at AS runtimeAt, json_extract(g.payload_json, '$.status') AS goalStatus,
      json_extract(s.state_json, '$.specState.status') AS specStatus,
      json_extract(s.state_json, '$.planState.status') AS planStatus,
      json_extract(s.state_json, '$.crew.active') AS crewActive,
      (SELECT role FROM session_messages WHERE session_id=s.id ORDER BY ordinal DESC LIMIT 1) AS lastRole,
      a.status AS scheduledStatus, coalesce(a.finished_at, a.started_at, a.created_at) AS scheduledAt
    FROM targets t JOIN sessions s ON s.id=t.id
    LEFT JOIN runtime_status r ON r.session_id=s.id
    LEFT JOIN session_goal_states g ON g.session_id=s.id
    LEFT JOIN scheduled_task_runs a ON a.id=(
      SELECT id FROM scheduled_task_runs WHERE session_id=s.id ORDER BY created_at DESC LIMIT 1
    )
    WHERE ${NOT_FEISHU}
  `).all();
  const unbound = db.prepare(`
    SELECT 'run:' || id AS id, json_extract(snapshot_json, '$.name') AS title,
      json_extract(snapshot_json, '$.projectDir') AS projectDir, status AS scheduledStatus,
      coalesce(finished_at, started_at, created_at) AS updatedAt, 1 AS unbound
    FROM scheduled_task_runs WHERE session_id='' AND status IN ('failed','interrupted','running','queued')
    ORDER BY created_at DESC LIMIT 50
  `).all();
  return [...sessions, ...unbound];
}

/** Sessions created for a Feishu key are driven by an outside bot, not the user's own work. */
export function isFeishuSessionInSqlite(sessionId) {
  return Boolean(getGlobalDatabase().prepare('SELECT 1 FROM feishu_sessions WHERE session_id = ?').get(String(sessionId || '')));
}

export function listSessionsFromSqlite(limit = 30, { includeEmpty = false, includeFeishu = false } = {}) {
  const db = getGlobalDatabase();
  const filters = [...(includeEmpty ? [] : ['s.message_count > 0']), ...(includeFeishu ? [] : [NOT_FEISHU])];
  const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
  return db.prepare(`
    WITH page AS MATERIALIZED (
      SELECT * FROM sessions s ${where} ORDER BY s.updated_at DESC LIMIT ?
    )
    SELECT s.id, s.title, s.updated_at, s.message_count, s.project_dir, s.model, s.mode,
      COALESCE(substr(replace(replace(m.content_text, char(10), ' '), char(13), ' '), 1, 80), '') AS preview
    FROM page s
    LEFT JOIN session_messages m ON m.session_id = s.id AND m.ordinal = (
      SELECT ordinal FROM session_messages WHERE session_id = s.id ORDER BY ordinal DESC LIMIT 1
    )
    ORDER BY s.updated_at DESC
  `).all(Math.max(1, Number(limit || 30))).map((row) => ({
    id: row.id,
    title: row.title,
    updatedAt: row.updated_at,
    messageCount: row.message_count,
    preview: row.preview,
    projectDir: row.project_dir,
    model: row.model,
    mode: row.mode
  }));
}

export function sessionProjectDirsFromSqlite() {
  return getGlobalDatabase().prepare(`SELECT DISTINCT s.project_dir FROM sessions s WHERE s.message_count > 0 AND ${NOT_FEISHU}
    UNION SELECT s.project_dir FROM scheduled_task_runs r JOIN sessions s ON s.id=r.session_id`).all().map((row) => row.project_dir);
}

export function listSessionPageFromSqlite({ projectDirs, limit = 10, cursor = null, searchQuery = '' }) {
  if (!projectDirs.length) return { sessions: [], hasMore: false, nextCursor: null };
  const db = getGlobalDatabase();
  const count = Math.max(1, Math.min(100, Math.floor(limit)));
  const conditions = ['(s.message_count > 0 OR s.id IN (SELECT session_id FROM scheduled_task_runs))', NOT_FEISHU, `s.project_dir IN (${projectDirs.map(() => '?').join(',')})`];
  const params = [...projectDirs];
  const searchContent = Array.from(searchQuery).length >= 3;
  if (searchQuery) {
    const titleMatch = "instr(lower(s.title), lower(?)) > 0";
    conditions.push(searchContent
      ? `(${titleMatch} OR s.id IN (SELECT session_id FROM content_hits))`
      : titleMatch);
    params.push(searchQuery);
    if (searchContent) {
      ensureSessionMessageSearchIndex(db);
      params.unshift(`"${searchQuery.replaceAll('"', '""')}"`);
    }
  }
  if (cursor) {
    conditions.push('(s.updated_at < ? OR (s.updated_at = ? AND s.id < ?))');
    params.push(cursor.updatedAt, cursor.updatedAt, cursor.id);
  }
  const contentHits = searchContent ? `content_hits AS MATERIALIZED (
    SELECT m.session_id, max(m.rowid) AS message_rowid
    FROM session_message_search(?) f
    JOIN session_messages m ON m.rowid = f.rowid
    GROUP BY m.session_id
  ),` : '';
  const matchPreview = searchContent ? `, substr(hit.content_text,
    max(1, instr(lower(hit.content_text), lower(?)) - 24), 100) AS matchPreview` : '';
  const matchJoin = searchContent ? `LEFT JOIN content_hits ON content_hits.session_id = s.id
    LEFT JOIN session_messages hit ON hit.rowid = content_hits.message_rowid` : '';
  const rows = db.prepare(`WITH ${contentHits} page AS MATERIALIZED (
    SELECT * FROM sessions s WHERE ${conditions.join(' AND ')}
    ORDER BY s.updated_at DESC, s.id DESC LIMIT ?
    ) SELECT s.id, s.title, s.updated_at AS updatedAt, s.message_count AS messageCount,
    s.project_dir AS projectDir, s.model, s.mode,
    (SELECT status FROM scheduled_task_runs WHERE session_id=s.id ORDER BY created_at DESC LIMIT 1) AS scheduledStatus,
    COALESCE(substr(replace(replace(m.content_text, char(10), ' '), char(13), ' '), 1, 80), '') AS preview
    ${matchPreview}
    FROM page s LEFT JOIN session_messages m ON m.session_id = s.id AND m.ordinal = (
      SELECT ordinal FROM session_messages WHERE session_id = s.id ORDER BY ordinal DESC LIMIT 1
    ) ${matchJoin} ORDER BY s.updated_at DESC, s.id DESC`)
    .all(...params, count + 1, ...(searchContent ? [searchQuery] : []));
  const sessions = rows.slice(0, count);
  const last = sessions.at(-1);
  return { sessions, hasMore: rows.length > count,
    nextCursor: rows.length > count ? { updatedAt: last.updatedAt, id: last.id } : null };
}

export function deleteSessionFromSqlite(sessionId) {
  forgetSessionMessageRefs(sessionId);
  const result = getGlobalDatabase().prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
  getGlobalDatabase().prepare('DELETE FROM runtime_status WHERE session_id = ?').run(sessionId);
  getGlobalDatabase().prepare('DELETE FROM feishu_sessions WHERE session_id = ?').run(sessionId);
  return Number(result.changes || 0) > 0;
}

export function saveUiTranscriptToSqlite(sessionId, messages = []) {
  const db = getGlobalDatabase();
  const now = new Date().toISOString();
  transaction(db, () => {
    db.prepare(`
      INSERT INTO sessions(id, created_at, updated_at, title, state_json, message_count)
      VALUES (?, ?, ?, '新会话', '{}', 0)
      ON CONFLICT(id) DO NOTHING
    `).run(sessionId, now, now);
    const upsert = db.prepare(`
      INSERT INTO ui_messages(session_id, ordinal, message_id, role, payload_json)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(session_id, ordinal) DO UPDATE SET
        message_id = excluded.message_id,
        role = excluded.role,
        payload_json = excluded.payload_json
      WHERE ui_messages.payload_json <> excluded.payload_json
    `);
    for (let ordinal = 0; ordinal < messages.length; ordinal += 1) {
      const message = messages[ordinal];
      upsert.run(sessionId, ordinal, String(message?.id || ''), String(message?.role || ''), JSON.stringify(message));
    }
    db.prepare('DELETE FROM ui_messages WHERE session_id = ? AND ordinal >= ?').run(sessionId, messages.length);
  });
}

export function loadUiTranscriptFromSqlite(sessionId) {
  const rows = getGlobalDatabase().prepare(`
    SELECT payload_json FROM ui_messages WHERE session_id = ? ORDER BY ordinal
  `).all(sessionId);
  if (!rows.length) return null;
  return rows.map((row) => parseJson(row.payload_json, null)).filter(Boolean);
}

/** True when a session still has persisted UI-transcript rows (display content). */
export function hasUiTranscriptInSqlite(sessionId) {
  const row = getGlobalDatabase().prepare(`
    SELECT COUNT(*) AS count FROM ui_messages WHERE session_id = ?
  `).get(String(sessionId || ''));
  return Number(row?.count || 0) > 0;
}

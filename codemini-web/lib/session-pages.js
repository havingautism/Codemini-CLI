import { sessionProjectDirsFromSqlite, listSessionPageFromSqlite } from '../../src/core/session-sqlite-store.js';
import { normalizeProjectDirKey, isGeneralWorkspaceProjectDir } from '../../src/core/webui-sidebar-config.js';

export const GENERAL_SESSION_GROUP = '__codemini_general__';

export function decodeSessionCursor(raw) {
  if (!raw) return null;
  try {
    if (raw.length > 2048) throw new Error();
    const cursor = JSON.parse(Buffer.from(raw, 'base64url').toString());
    if (typeof cursor.id !== 'string' || !cursor.id || typeof cursor.updatedAt !== 'string' || !Number.isFinite(Date.parse(cursor.updatedAt))) throw new Error();
    return { id: cursor.id, updatedAt: cursor.updatedAt };
  } catch { throw new Error('Invalid session cursor'); }
}

function extraKeysForGroup(groupKey, extraDirsByGroup) {
  if (!extraDirsByGroup || groupKey === GENERAL_SESSION_GROUP) return [];
  const raw = extraDirsByGroup instanceof Map
    ? extraDirsByGroup.get(groupKey)
    : extraDirsByGroup[groupKey];
  if (!Array.isArray(raw)) return [];
  return raw.map(normalizeProjectDirKey).filter(Boolean);
}

function getSessionGroupOwners(active, extraDirsByGroup) {
  const activeKeys = new Set(active.map(normalizeProjectDirKey).filter(Boolean));
  const owners = new Map([...activeKeys].map((key) => [key, key]));
  for (const parentKey of activeKeys) {
    for (const key of extraKeysForGroup(parentKey, extraDirsByGroup)) {
      if (!owners.has(key)) owners.set(key, parentKey);
    }
  }
  return owners;
}

export function getSessionGroupPage({
  groupKey,
  active,
  cursor = null,
  projectDirs = sessionProjectDirsFromSqlite(),
  extraDirsByGroup = null,
  owners = getSessionGroupOwners(active, extraDirsByGroup),
}) {
  const key = groupKey === GENERAL_SESSION_GROUP ? groupKey : normalizeProjectDirKey(groupKey);
  const owner = key === GENERAL_SESSION_GROUP ? key : owners.get(key);
  if (!owner) {
    return { sessions: [], hasMore: false, nextCursor: null };
  }
  const dirs = projectDirs.filter((dir) => key === GENERAL_SESSION_GROUP
    ? isGeneralWorkspaceProjectDir(dir)
    : !isGeneralWorkspaceProjectDir(dir) && normalizeProjectDirKey(dir) === key);
  const page = listSessionPageFromSqlite({ projectDirs: dirs, limit: key === GENERAL_SESSION_GROUP ? 10 : 5, cursor });
  return {
    ...page,
    nextCursor: page.nextCursor ? Buffer.from(JSON.stringify(page.nextCursor)).toString('base64url') : null,
    sessions: page.sessions.map((session) => ({
      ...session,
      scheduledTask: Boolean(session.scheduledStatus),
      projectKey: normalizeProjectDirKey(session.projectDir),
      groupKey: owner,
      isGeneral: key === GENERAL_SESSION_GROUP,
    })),
  };
}

export function getSessionSidebarSnapshot(active, { extraDirsByGroup = null } = {}) {
  const projectDirs = sessionProjectDirsFromSqlite();
  const owners = getSessionGroupOwners(active, extraDirsByGroup);
  const keys = [GENERAL_SESSION_GROUP, ...owners.keys()];
  const pages = {};
  const sessions = [];
  for (const groupKey of keys) {
    const page = getSessionGroupPage({ groupKey, projectDirs, owners });
    pages[groupKey] = { hasMore: page.hasMore, nextCursor: page.nextCursor };
    sessions.push(...page.sessions);
  }
  sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id));
  return { sessions, pages };
}

export function searchSessionSidebar({ active, query, cursor = null, extraDirsByGroup = null }) {
  const owners = getSessionGroupOwners(active, extraDirsByGroup);
  const projectDirs = sessionProjectDirsFromSqlite().filter((dir) => {
    if (isGeneralWorkspaceProjectDir(dir)) return true;
    const key = normalizeProjectDirKey(dir);
    return owners.has(key);
  });
  const page = listSessionPageFromSqlite({ projectDirs, searchQuery: query, limit: 30, cursor });
  return {
    ...page,
    nextCursor: page.nextCursor ? Buffer.from(JSON.stringify(page.nextCursor)).toString('base64url') : null,
    sessions: page.sessions.map((session) => {
      const projectKey = normalizeProjectDirKey(session.projectDir);
      const isGeneral = isGeneralWorkspaceProjectDir(session.projectDir);
      return {
        ...session,
        scheduledTask: Boolean(session.scheduledStatus),
        projectKey,
        groupKey: isGeneral ? GENERAL_SESSION_GROUP : owners.get(projectKey),
        isGeneral,
      };
    }),
  };
}

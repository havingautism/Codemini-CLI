import { normalizeProjectDirKey } from "../../../shared/project-key.js";
import { ACTIVE_SESSION_STATUSES, isSidebarChatSessionActive } from "./session-ui-state.js";

function pathBasename(value) {
  const normalized = String(value || "").replace(/\\/g, "/").replace(/\/+$/, "");
  return normalized.split("/").filter(Boolean).pop() || String(value || "");
}

function branchLeafName(branch) {
  const clean = String(branch || "").trim();
  if (!clean) return "";
  const parts = clean.split("/").filter(Boolean);
  return parts[parts.length - 1] || clean;
}

/** Windows-safe lookup into gitBatch by normalized project key. */
export function lookupProjectGitInfo(gitBatch, projectKey, projectSessions = []) {
  if (!gitBatch || typeof gitBatch !== "object") return null;
  const normalizedTarget = normalizeProjectDirKey(projectKey);
  if (gitBatch[projectKey]) return gitBatch[projectKey];
  if (normalizedTarget && gitBatch[normalizedTarget]) return gitBatch[normalizedTarget];

  const sample = Array.isArray(projectSessions) ? projectSessions[0] : null;
  if (sample?.projectDir && gitBatch[sample.projectDir]) return gitBatch[sample.projectDir];
  if (sample?.projectKey && gitBatch[sample.projectKey]) return gitBatch[sample.projectKey];

  if (!normalizedTarget) return null;
  for (const [key, value] of Object.entries(gitBatch)) {
    if (normalizeProjectDirKey(key) === normalizedTarget) return value;
  }
  return null;
}

/**
 * Map linked git worktree keys back to their parent active project key,
 * skipping any worktree that is itself explicitly listed as an active project.
 */
export function buildWorktreeParentMap(activeProjectDirs = [], gitBatch = {}) {
  const activeKeys = new Set(
    (Array.isArray(activeProjectDirs) ? activeProjectDirs : [])
      .map(normalizeProjectDirKey)
      .filter((key) => key && key !== "unknown"),
  );
  const parentByWorktree = new Map();
  if (!activeKeys.size || !gitBatch || typeof gitBatch !== "object") {
    return parentByWorktree;
  }

  for (const activeKey of activeKeys) {
    const info = lookupProjectGitInfo(gitBatch, activeKey);
    const worktrees = Array.isArray(info?.worktrees) ? info.worktrees : [];
    for (const wt of worktrees) {
      const wtKey = normalizeProjectDirKey(wt?.key || wt?.path);
      if (!wtKey || wtKey === activeKey || activeKeys.has(wtKey)) continue;
      if (!parentByWorktree.has(wtKey)) {
        parentByWorktree.set(wtKey, activeKey);
      }
    }
  }
  return parentByWorktree;
}

function resolveWorktreeDisplay(wt, projectName) {
  const branch = String(wt?.branch || "").trim();
  const head = String(wt?.head || "").trim();
  const folderName = String(wt?.name || "").trim() || pathBasename(wt?.path);
  const leaf = branchLeafName(branch);

  if (wt?.isPrimary) {
    if (branch && branch.includes("/")) {
      return { title: leaf || branch, branchLabel: branch };
    }
    if (branch) {
      return { title: branch, branchLabel: null };
    }
    return {
      title: folderName || projectName || "primary",
      branchLabel: head ? `HEAD @${head}` : null,
    };
  }

  if (wt?.isCrew) {
    const title = leaf || folderName || "crew";
    const branchLabel = branch || (head ? `HEAD @${head}` : null);
    return {
      title,
      branchLabel: branchLabel && branchLabel !== title ? branchLabel : branch || branchLabel,
    };
  }

  const title = folderName || leaf || branch || "worktree";
  const branchLabel = branch || (head ? `HEAD @${head}` : null);
  return {
    title,
    branchLabel: branchLabel && branchLabel !== title ? branchLabel : null,
  };
}

/**
 * Partition a project's sessions into Orca-style worktree sections.
 * Non-git projects return `isGit: false` with `looseSessions`.
 */
export function buildProjectWorktreeSections({
  projectKey,
  projectPath = "",
  projectName = "",
  git = null,
  sessions = [],
  currentSessionId = "",
  activeWorktreeKey = "",
  currentView = "chat",
} = {}) {
  const list = Array.isArray(sessions) ? sessions : [];
  const normalizedProjectKey = normalizeProjectDirKey(projectKey || projectPath);
  if (!git?.isGit) {
    return {
      isGit: false,
      branch: null,
      worktrees: [],
      looseSessions: list.filter((session) =>
        normalizeProjectDirKey(session?.projectDir || session?.projectKey) === normalizedProjectKey),
    };
  }

  const rawWorktrees = Array.isArray(git.worktrees) && git.worktrees.length > 0
    ? git.worktrees
    : [
        {
          path: projectPath || projectKey,
          key: normalizedProjectKey,
          name: projectName || pathBasename(projectPath || projectKey),
          branch: git.branch || null,
          head: null,
          detached: false,
          isPrimary: true,
          isCrew: false,
          locked: false,
        },
      ];

  const normalizedActiveWorktree = normalizeProjectDirKey(activeWorktreeKey);
  const sections = rawWorktrees.map((wt, index) => {
    const wtKey = normalizeProjectDirKey(wt?.key || wt?.path) || normalizedProjectKey;
    const isPrimary = Boolean(wt?.isPrimary) || (index === 0 && !rawWorktrees.some((item) => item?.isPrimary));
    const isCrew = Boolean(wt?.isCrew) || wtKey.includes("/.codemini/crew/worktrees/");
    const display = resolveWorktreeDisplay({ ...wt, isPrimary, isCrew }, projectName);
    return {
      key: wtKey,
      path: String(wt?.path || projectPath || projectKey).trim(),
      name: String(wt?.name || pathBasename(wt?.path || projectPath || projectKey)).trim(),
      title: display.title,
      branch: wt?.branch || null,
      branchLabel: display.branchLabel,
      head: wt?.head || null,
      detached: Boolean(wt?.detached),
      isPrimary,
      isCrew,
      kind: isPrimary ? "primary" : isCrew ? "crew" : "worktree",
      isActive: false,
      hasRunning: false,
      sessions: [],
    };
  });

  const byKey = new Map(sections.map((section) => [section.key, section]));
  const primarySection =
    sections.find((section) => section.key === normalizedProjectKey) ||
    sections.find((section) => section.isPrimary) ||
    sections[0];

  for (const session of list) {
    const sessionKey = normalizeProjectDirKey(session?.projectDir || session?.projectKey);
    byKey.get(sessionKey)?.sessions.push(session);
  }

  for (const section of sections) {
    section.hasRunning = section.sessions.some((session) =>
      ACTIVE_SESSION_STATUSES.has(session?.runtimeStatus),
    );
    const hasActiveSession = section.sessions.some((session) =>
      isSidebarChatSessionActive(session?.id, currentSessionId, currentView),
    );
    section.isActive =
      hasActiveSession ||
      (Boolean(normalizedActiveWorktree) &&
        section.key === normalizedActiveWorktree &&
        currentView === "chat");
  }

  // Keep worktree card order stable so clicking between worktrees never jumps the list:
  // primary first, then linked worktrees alphabetically, then crew worktrees alphabetically.
  sections.sort((left, right) => {
    if (left.isPrimary !== right.isPrimary) return left.isPrimary ? -1 : 1;
    if (left.isCrew !== right.isCrew) return left.isCrew ? 1 : -1;
    const byTitle = left.title.localeCompare(right.title);
    return byTitle !== 0 ? byTitle : left.key.localeCompare(right.key);
  });

  return {
    isGit: true,
    branch: git.branch || primarySection?.branch || null,
    worktrees: sections,
    looseSessions: [],
  };
}

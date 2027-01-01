import { normalizeProjectDirKey } from "../../../shared/project-key.js";
import {
  EMPTY_WORKSPACE_TABS,
  NEW_WORKSPACE_TAB,
  openWorkspacePicker,
  openWorkspaceTool,
  removeWorkspaceTab,
} from "./workspace-tabs.js";

export const GENERAL_WORKSPACE_KEY = "__codemini_general__";
export const VISUAL_FEEDBACK_TAB_ID = "visual-feedback";
export const DEFAULT_RAIL_WIDTH = 500;
export const MIN_RAIL_WIDTH = 340;
const WIDTH_PREFIX = "codemini-workspace-width:";

export function readRailWidth(projectKey, storage) {
  if (!projectKey) return DEFAULT_RAIL_WIDTH;
  try {
    const width = Number((storage ?? globalThis.localStorage).getItem(WIDTH_PREFIX + projectKey));
    if (Number.isSafeInteger(width) && width >= MIN_RAIL_WIDTH) return width;
  } catch {
    // Browser storage may be blocked.
  }
  return DEFAULT_RAIL_WIDTH;
}

export function saveRailWidth(projectKey, width, storage) {
  if (!projectKey || !Number.isSafeInteger(width) || width < MIN_RAIL_WIDTH) return;
  try {
    (storage ?? globalThis.localStorage).setItem(WIDTH_PREFIX + projectKey, String(width));
  } catch {
    // The in-memory project state still works when storage is unavailable.
  }
}

export function workspaceProjectKey({ isGeneral = false, cwd = "", projectDir = "" } = {}) {
  if (isGeneral) return GENERAL_WORKSPACE_KEY;
  const dir = String(cwd || projectDir || "").trim();
  if (!dir) return "";
  return normalizeProjectDirKey(dir) || "";
}

export function createEmptyProjectRail() {
  return {
    tabs: [{ ...NEW_WORKSPACE_TAB }],
    activeId: NEW_WORKSPACE_TAB.id,
    nextTerminal: 1,
    panelWidth: DEFAULT_RAIL_WIDTH,
    sideRailOpen: false,
    filesVisited: false,
    fileTree: { browsePath: "", mode: "tree", preview: null, searchTerm: "" },
    gitSelectedFile: null,
  };
}

export const EMPTY_PROJECT_RAIL = createEmptyProjectRail();

export function createEmptySessionRail() {
  return {
    visualFeedbackOpen: false,
    overlayId: null,
    hiddenAgentTabs: [],
  };
}

export const EMPTY_SESSION_RAIL = createEmptySessionRail();

export function updateKeyedState(map, key, updater, createEmpty) {
  if (!key) return map;
  const current = map[key] || createEmpty();
  const next = updater(current);
  if (next === current) return map;
  return { ...map, [key]: next };
}

export function openProjectTool(rail, type, terminalId = "") {
  if (type === VISUAL_FEEDBACK_TAB_ID || type === "agent") return rail;
  const tabs = openWorkspaceTool(rail, type, terminalId);
  return {
    ...rail,
    ...tabs,
    filesVisited: type === "files" ? true : rail.filesVisited,
  };
}

export function closeProjectTab(rail, id) {
  const tab = rail.tabs.find((item) => item.id === id);
  const next = removeWorkspaceTab(rail, id);
  if (tab?.type === "files") {
    return {
      ...next,
      filesVisited: false,
      fileTree: { browsePath: "", mode: "tree", preview: null, searchTerm: "" },
    };
  }
  return next;
}

export function patchProjectRail(rail, patch) {
  return { ...rail, ...patch };
}

export function openSessionVisualFeedback(sessionRail) {
  return {
    ...sessionRail,
    visualFeedbackOpen: true,
    overlayId: VISUAL_FEEDBACK_TAB_ID,
  };
}

export function closeSessionVisualFeedback(sessionRail) {
  return {
    ...sessionRail,
    visualFeedbackOpen: false,
    overlayId: sessionRail.overlayId === VISUAL_FEEDBACK_TAB_ID ? null : sessionRail.overlayId,
  };
}

export function hideSessionAgentTab(sessionRail, id) {
  const hidden = sessionRail.hiddenAgentTabs || [];
  if (hidden.includes(id)) {
    return sessionRail.overlayId === id ? { ...sessionRail, overlayId: null } : sessionRail;
  }
  return {
    ...sessionRail,
    hiddenAgentTabs: [...hidden, id],
    overlayId: sessionRail.overlayId === id ? null : sessionRail.overlayId,
  };
}

export function selectWorkspaceSurface(projectRail, sessionRail, activeId, agentCommandIds = []) {
  if (activeId === VISUAL_FEEDBACK_TAB_ID) {
    if (!sessionRail.visualFeedbackOpen) return { projectRail, sessionRail };
    return {
      projectRail,
      sessionRail: { ...sessionRail, overlayId: VISUAL_FEEDBACK_TAB_ID },
    };
  }
  if (agentCommandIds.includes(activeId)) {
    return {
      projectRail,
      sessionRail: { ...sessionRail, overlayId: activeId },
    };
  }
  return {
    projectRail: { ...projectRail, activeId },
    sessionRail: { ...sessionRail, overlayId: null },
  };
}

export function resolveWorkspaceActiveId({
  projectRail = EMPTY_PROJECT_RAIL,
  sessionRail = EMPTY_SESSION_RAIL,
  agentCommandIds = [],
} = {}) {
  const overlay = sessionRail.overlayId;
  if (overlay === VISUAL_FEEDBACK_TAB_ID && sessionRail.visualFeedbackOpen) {
    return VISUAL_FEEDBACK_TAB_ID;
  }
  if (overlay && agentCommandIds.includes(overlay)) return overlay;
  return projectRail.activeId || NEW_WORKSPACE_TAB.id;
}

// Re-export tab helpers so call sites and tests can stay on one module.
export {
  EMPTY_WORKSPACE_TABS,
  NEW_WORKSPACE_TAB,
  openWorkspacePicker,
  openWorkspaceTool,
  removeWorkspaceTab,
};

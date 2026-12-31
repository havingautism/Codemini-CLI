import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { t } from "../../i18n/index.js";
import { applyAppearance, readAppearance } from "../lib/ui-appearance.js";
import * as api from "../hooks/use-api.js";
import { extractReasoningRuntimePatch } from "../lib/reasoning-controls.js";
import {
  createGitWorkspaceError,
  createGitWorkspaceLoading,
  createGitWorkspaceReady,
} from "../hooks/use-git-workspace.js";
import { parseUserBannerAttachmentsFromModelContent, enrichUiMessagesWithScrapbookAttachments, pickScrapbookAttachments } from "../lib/message-attachments.js";
import { CHAT_ACTION_NAMES, LOCAL_SPEC_REVIEW_ACTIONS } from "../lib/chat-action-names.js";
import {
  operationKey,
  reportedOperationError,
  waitForAcceptedOperation,
} from "../lib/chat-operation-waiter.js";
import {
  finishInitialization,
} from "../lib/async-lifecycle.js";
import { createStreamEventBatcher } from "../lib/stream-event-batcher.js";
import {
  activateSession,
  alignSessionAssistantMessages,
  alignSessionUserMessages,
  hydrateSessionRuntimes,
  isSessionBusyInState,
  mergeAlignedAssistantSkillContext,
  mergeAlignedUserContext,
  projectVisibleSessionState,
  reconcileSessionMessages,
  reduceSessionEvent,
  rollbackOptimisticSandboxMode,
  runSessionOperation,
} from "../lib/session-state.js";
import { isSessionTurnBusyResult } from "../lib/session-turn-busy.js";
import { buildMcpToolDisplayLabels } from "../../../../src/core/mcp-tool-display.js";
import { setMcpToolDisplayLabels } from "../../../../src/core/tool-display.js";
import {
  ACTIVE_SESSION_STATUSES,
  activeSessionIds,
  abortSessionIds,
  buildConversationStartSidebarEntry,
  mergeSessionPage,
  mergeSessionPageMetadata,
  patchSidebarSession,
  projectSessionRuntime,
  upsertSidebarSession,
} from "../lib/session-ui-state.js";
import { normalizeProjectDirKey } from "../../../shared/project-key.js";
import {
  findPlanStepMessageId,
  findRestorableActiveMessageId,
  isCompletedStatus,
  settleCompletedPlanToolCards,
  settleRunningCreatePlanCards,
  updatePlanOverviewStepStatus,
  planRunFromTranscript,
} from "../lib/plan-ui-state.js";
import { repairCrewSessionMessages } from "../lib/crew-ui-state.js";
import {
  addSkillToSegments,
  applyTaskReconciliationSnapshot,
  finishStreamingTextSegments,
  finishThinkingSegments,
  mergeUsage,
  normalizeUsage,
  settleIncompleteTranscriptMessage,
  repairSettledTranscriptMessages,
  removeEmptyAssistantPlaceholders,
  latestRetryableMessageId,
  updateSkillInSegments,
} from "../../../shared/transcript-segments.js";
import { buildHookSegmentEvent } from "../../../shared/hook-ui.js";
import { skillBadgesFromSessionMessage } from "../lib/user-skill-prompt.js";
import { isSupersededWaitingResponse } from "../lib/chat-empty-state.js";
import { placeAcceptedUserMessage } from "../lib/user-message-order.js";
import {
  shouldShowCrewModeFileChanges,
} from "../lib/crew-ui-state.js";

const AppContext = createContext(null);
const AppActionsContext = createContext(null);
const RuntimeModeContext = createContext("normal");
const CrewActiveContext = createContext(false);
const CurrentSessionIdContext = createContext(null);

function isAbortRelatedText(text = "") {
  const trimmed = String(text || "").trim();
  return (
    /^Aborted:/i.test(trimmed) ||
    /^Failed:\s*This operation was aborted\.?$/i.test(trimmed) ||
    /operation was aborted/i.test(trimmed)
  );
}

function isAbortRelatedResult(result = {}) {
  return (
    !!result.aborted ||
    result.type === "aborted" ||
    (result.type === "error" && isAbortRelatedText(result.text))
  );
}

function isManualAbortDividerMessage(message = {}) {
  return (
    message?.dividerType === "manual-abort" ||
    message?.dividerType === "abort"
  );
}

function markPreviousAssistantManualAborted(messages = [], fromIndex = -1) {
  const list = Array.isArray(messages) ? [...messages] : [];
  const start = fromIndex < 0 ? list.length + fromIndex : fromIndex;
  for (let i = start; i >= 0; i--) {
    const prev = list[i];
    if (
      !prev ||
      prev.role === "you" ||
      prev.role === "divider" ||
      prev.role === "system"
    ) {
      continue;
    }
    list[i] = settleIncompleteTranscriptMessage(
      { ...prev, isComplete: true },
      { reason: "aborted" },
    );
    break;
  }
  return list;
}

function stripAbortTextSegments(segments = []) {
  return (Array.isArray(segments) ? segments : []).filter(
    (seg) => !(seg?.type === "text" && isAbortRelatedText(seg.text || "")),
  );
}

function sanitizeManualAbortMessages(messages = []) {
  const list = Array.isArray(messages) ? messages : [];
  const result = [];
  for (const message of list) {
    if (isManualAbortDividerMessage(message)) {
      const folded = markPreviousAssistantManualAborted(result);
      result.length = 0;
      result.push(...folded);
      continue;
    }
    const text = String(message?.text || message?.content || "").trim();
    if (message?.role === "error" && isAbortRelatedText(text)) {
      const folded = markPreviousAssistantManualAborted(result);
      result.length = 0;
      result.push(...folded);
      continue;
    }
    result.push(message);
  }
  return result.map((message) => {
    const segments = stripAbortTextSegments(message.segments || []);
    const plainText = String(message?.text || "").trim();
    const hadAbortText =
      message?.manualAborted ||
      isAbortRelatedText(plainText) ||
      (Array.isArray(message.segments) &&
        message.segments.some(
          (seg) => seg?.type === "text" && isAbortRelatedText(seg.text || ""),
        ));
    if (!hadAbortText) return message;
    const next = {
      ...message,
      manualAborted: true,
      isComplete: true,
      segments,
    };
    if (isAbortRelatedText(plainText)) {
      delete next.text;
    }
    return next;
  });
}

function isProjectIndexEvent(event) {
  const name = String(event?.name || "").toLowerCase();
  const summary = String(event?.summary || "").toLowerCase();
  return (
    name.includes("project_index") ||
    name.includes("initializeprojectindex") ||
    summary.includes("project_index(") ||
    (summary.includes("initialized ") && summary.includes("/.codemini"))
  );
}

function parseRoute() {
  const path = window.location.pathname.replace(/\/+$/, "") || "/";
  const params = new URLSearchParams(window.location.search);
  const chatMatch = path.match(/^\/chat\/([^/]+)$/);
  const scrapbookMatch = path.match(/^\/scrapbook\/([^/]+)$/);
  const researchMatch = path.match(/^\/research\/([^/]+)$/);
  if (chatMatch)
    return {
      view: "chat",
      sessionId: decodeURIComponent(chatMatch[1]),
      targetMessageId: params.get("message") || "",
    };
  if (path === "/sessions") return { view: "sessions" };
  if (path === "/activity") return { view: "activity" };
  if (path === "/scheduled-tasks") return { view: "scheduled-tasks" };
  if (scrapbookMatch) {
    return {
      view: "scrapbook",
      scrapbookEntryId: decodeURIComponent(scrapbookMatch[1]),
    };
  }
  if (path === "/scrapbook") return { view: "scrapbook" };
  if (researchMatch) {
    return {
      view: "research",
      researchSessionId: decodeURIComponent(researchMatch[1]),
    };
  }
  if (path === "/research") return { view: "research" };
  return { view: "chat" };
}

function routeFor(view, sessionId, options = {}) {
  if (view === "sessions") return "/sessions";
  if (view === "activity") return "/activity";
  if (view === "scheduled-tasks") return "/scheduled-tasks";
  if (view === "scrapbook") {
    const scrapbookEntryId = String(options.scrapbookEntryId || "").trim();
    return scrapbookEntryId
      ? `/scrapbook/${encodeURIComponent(scrapbookEntryId)}`
      : "/scrapbook";
  }
  if (view === "research") {
    const researchSessionId = String(options.researchSessionId || "").trim();
    return researchSessionId
      ? `/research/${encodeURIComponent(researchSessionId)}`
      : "/research";
  }
  const messageId = String(options.messageId || "").trim();
  return sessionId
    ? `/chat/${encodeURIComponent(sessionId)}${messageId ? `?message=${encodeURIComponent(messageId)}` : ""}`
    : "/";
}

function updateRoute(
  view,
  sessionId,
  { replace = false, projectPath = "", scrapbookEntryId = "", researchSessionId = "", messageId = "" } = {},
) {
  const next = routeFor(view, sessionId, { projectPath, scrapbookEntryId, researchSessionId, messageId });
  if (`${window.location.pathname}${window.location.search}` === next) return;
  const st = {
    view,
    sessionId: sessionId || null,
    projectPath: projectPath || null,
    scrapbookEntryId: scrapbookEntryId || null,
    researchSessionId: researchSessionId || null,
    targetMessageId: messageId || null,
  };
  if (replace) window.history.replaceState(st, "", next);
  else window.history.pushState(st, "", next);
}

function projectNameFromRuntimeState(rs = {}) {
  if (rs.isGeneral) return "__codemini_general__";
  const dir = rs.cwd || rs.projectDir || "";
  return dir.split(/[/\\]/).pop() || dir || "...";
}

const initialState = {
  stage: "idle",
  busy: false,
  // Per-session prompt queue: { [sessionId]: [text, ...] } — prompts typed while
  // a turn is running wait here instead of failing the in-flight guard.
  pendingQueues: {},
  currentView: "chat",
  scrapbookEntryId: null,
  researchSessionId: null,
  targetMessageId: null,
  pendingScrapbookContext: null,
  runtimeState: null,
  // 每次任务决策助手事件到达时递增，驱动轨迹面板实时刷新审计记录。
  harnessRevision: 0,
  currentSessionId: null,
  sessionRuntimeById: {},
  sessionMessagesById: {},
  live: false,
  agentTerminalRevision: 0,
  stageLabel: "",
  messages: [],
  activeMsgId: null,
  pendingToolChanges: [],
  planSteps: [],
  pendingSpecApproval: null,
  pendingReflectApproval: null,
  reflectDialogOpen: false,
  reflectDialogError: "",
  reflectDialogResult: "",
  dreamDialogOpen: false,
  dreamDialogStatus: "idle",
  dreamDialogResult: null,
  dreamDialogError: "",
  runtimeActivities: [],
  approvalRequest: null,
  userInputRequest: null,
  runtimeConnected: false,
  config: null,
  configStatus: null,
  windowsSandboxSetup: null,
  configOpen: false,
  projectOpen: false,
  skillsOpen: false,
  mcpOpen: false,
  hooksOpen: false,
  memoryOpen: false,
  soulsOpen: false,
  soulsRevision: 0,
  aboutOpen: false,
  gitDiffOpen: false,
  sessions: [],
  sessionPages: {},
  projectCwd: null,
  isGeneral: false,
  history: [],
  skills: [],
  gitWorkspace: { status: "loading", sessionId: "" },
  gitBatch: {},
  versionInfo: null,
  updateStatus: null,
  initialLoading: true,
  sessionsLoading: false,
  messagesLoading: false,
};

const DEFAULT_RUNTIME_ACTIVITY_CLEAR_MS = 6500;

function runtimeActivityStatus(activity) {
  return activity?.status || "done";
}

function isStickyRuntimeActivity(activity) {
  const key = activity?.key || activity?.id || "runtime";
  return (
    activity?.sticky === true ||
    (key === "reflect" && runtimeActivityStatus(activity) === "running")
  );
}

function collapseRenderedSkillPrompt(content) {
  const text = String(content || "");
  const match = text.match(/^\[Executing skill: \/([^\]\s]+)\]\n\n/);
  if (!match) return text;

  const skillName = match[1];
  const prefix = `/${skillName}`;
  const currentQuestion = text.match(/\nCurrent question:\n([\s\S]+)$/);
  if (currentQuestion?.[1]?.trim())
    return `${prefix} ${currentQuestion[1].trim()}`;
  return prefix;
}

function getReasoningTextFromDetails(details) {
  if (!Array.isArray(details)) return "";
  return details
    .map((block) => {
      if (!block || typeof block !== "object") return "";
      if (block.type === "thinking") return block.thinking || block.text || "";
      if (block.type === "reasoning" || block.type === "reasoning_content")
        return block.text || block.reasoning_content || "";
      if (block.type === "redacted_thinking") return "[redacted thinking]";
      return "";
    })
    .filter(Boolean)
    .join("\n\n");
}

function getMessageReasoningText(msg) {
  return (
    String(msg?.reasoningContent || msg?.reasoning_content || "").trim() ||
    getReasoningTextFromDetails(
      msg?.reasoningDetails || msg?.reasoning_details,
    ).trim()
  );
}

function fileChangeKey(change) {
  if (!change?.path) return "";
  return JSON.stringify({
    path: String(change.path || ""),
    action: String(change.action || ""),
    linesAdded: Number(change.linesAdded || 0),
    linesRemoved: Number(change.linesRemoved || 0),
    changedLine: Number(change.changedLine || 0),
    diffPreview: String(change.diffPreview || ""),
    changeSetId: String(change.changeSetId || ""),
  });
}

function appendUniqueFileChanges(existing = [], changes = []) {
  const next = Array.isArray(existing) ? [...existing] : [];
  const seen = new Set(next.map(fileChangeKey).filter(Boolean));
  for (const change of Array.isArray(changes) ? changes : [changes]) {
    const key = fileChangeKey(change);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    next.push(change);
  }
  return next;
}

function buildChangeStateMap(changeSets = []) {
  const map = new Map();
  for (const changeSet of Array.isArray(changeSets) ? changeSets : []) {
    const id = String(changeSet?.id || "").trim();
    if (!id) continue;
    map.set(id, {
      revertedAt: changeSet.revertedAt || null,
    });
  }
  return map;
}

function enrichFileChange(change, changeStateMap) {
  if (!change || typeof change !== "object") return change;
  const id = String(change.changeSetId || "").trim();
  if (!id) return change;
  const state = changeStateMap.get(id);
  if (!state?.revertedAt) return change;
  return { ...change, revertedAt: state.revertedAt };
}

function enrichFileChanges(changes, changeStateMap) {
  if (!Array.isArray(changes) || !changes.length) return changes;
  return changes.map((change) => enrichFileChange(change, changeStateMap));
}

function enrichMessageChangeStates(messages, changeSets = []) {
  const changeStateMap = buildChangeStateMap(changeSets);
  if (!changeStateMap.size) return messages;
  return (Array.isArray(messages) ? messages : []).map((message) => ({
    ...message,
    fileChanges: enrichFileChanges(message.fileChanges, changeStateMap),
    segments: Array.isArray(message.segments)
      ? message.segments.map((segment) => {
          if (segment?.type !== "tools" || !Array.isArray(segment.cards))
            return segment;
          return {
            ...segment,
            cards: segment.cards.map((card) => ({
              ...card,
              fileChange: enrichFileChange(card.fileChange, changeStateMap),
              fileChanges: enrichFileChanges(card.fileChanges, changeStateMap),
            })),
          };
        })
      : message.segments,
  }));
}

function markMessagesChangesReverted(
  messages,
  ids = [],
  revertedAt = new Date().toISOString(),
) {
  const set = new Set(
    (Array.isArray(ids) ? ids : [ids])
      .map((id) => String(id || "").trim())
      .filter(Boolean),
  );
  if (!set.size) return messages;
  const markChange = (change) => {
    if (!change || typeof change !== "object") return change;
    return set.has(String(change.changeSetId || "").trim())
      ? { ...change, revertedAt }
      : change;
  };
  return (Array.isArray(messages) ? messages : []).map((message) => ({
    ...message,
    fileChanges: Array.isArray(message.fileChanges)
      ? message.fileChanges.map(markChange)
      : message.fileChanges,
    segments: Array.isArray(message.segments)
      ? message.segments.map((segment) => {
          if (segment?.type !== "tools" || !Array.isArray(segment.cards))
            return segment;
          return {
            ...segment,
            cards: segment.cards.map((card) => ({
              ...card,
              fileChange: markChange(card.fileChange),
              fileChanges: Array.isArray(card.fileChanges)
                ? card.fileChanges.map(markChange)
                : card.fileChanges,
            })),
          };
        })
      : message.segments,
  }));
}

// Helper to update messages immutably while preserving all other state
function mapMessages(prev, activeId, mapper) {
  return {
    ...prev,
    messages: prev.messages.map((m) => (m.id === activeId ? mapper(m) : m)),
  };
}

function removeTransientMessages(messages, keys) {
  const set = new Set(Array.isArray(keys) ? keys : [keys]);
  return messages.filter((m) => {
    if (set.has(m.transientKey)) return false;
    const text = String(m.text || "");
    if (
      set.has("plan-waiting-review") &&
      (text.includes("等待计划审阅") ||
        text.includes("Waiting for plan review"))
    )
      return false;
    if (
      set.has("waiting-response") &&
      (text.includes("等待回复") || text.includes("Waiting for response"))
    )
      return false;
    return true;
  });
}

function isPlanSystemSummaryText(text) {
  const value = String(text || "");
  return (
    value.includes("Auto plan finished") ||
    value.includes("Plan created for engineering-mode execution") ||
    value.includes("Plan created and waiting for approval") ||
    value.includes("Pending plan approval") ||
    value.includes("Pending plan approval")
  );
}

function isReflectSystemSummaryText(text) {
  const value = String(text || "");
  return (
    value.includes("Reflect skill draft pending.") ||
    value.includes("Reflect skill draft revised.") ||
    value.includes("Reflect skill written and loaded:") ||
    value.includes("Reflect skill draft discarded.") ||
    value.includes("Reflect skill draft rejected.") ||
    value.includes("Reflect found no reusable skill candidate.")
  );
}

function isDreamSystemSummaryText(text) {
  return String(text || "").trimStart().startsWith("Dream ");
}

function getRuntimeActivityFromSystemText(text) {
  const value = String(text || "").trim();
  if (value.startsWith("Reflect skill written and loaded:")) {
    const command = value.match(/\/[A-Za-z0-9_-]+/)?.[0] || "";
    return {
      key: "reflect",
      status: "done",
      label: t("runtimeActivityReflectSaved"),
      detail: command,
    };
  }
  if (value.startsWith("Reflect skill draft revised.")) {
    return {
      key: "reflect",
      status: "running",
      label: t("runtimeActivityReflectRevised"),
    };
  }
  if (value.startsWith("Reflect skill draft pending.")) {
    return {
      key: "reflect",
      status: "running",
      label: t("runtimeActivityReflectPending"),
    };
  }
  if (value.startsWith("Reflect skill draft discarded.")) {
    return {
      key: "reflect",
      status: "done",
      label: t("runtimeActivityReflectDiscarded"),
    };
  }
  if (value.startsWith("Reflect found no reusable skill candidate.")) {
    return {
      key: "reflect",
      status: "done",
      label: t("runtimeActivityReflectNone"),
    };
  }
  if (value.startsWith("Dream failed:")) {
    return {
      key: "dream",
      status: "error",
      label: t("runtimeActivityDreamError"),
      detail: value.slice("Dream failed:".length).trim(),
    };
  }
  if (value.startsWith("Dream done")) {
    return {
      key: "dream",
      status: "done",
      label: t("runtimeActivityDreamDone"),
    };
  }
  if (value.startsWith("Micro-compact")) {
    return {
      key: "compact",
      status: "done",
      label: value.includes(" preview")
        ? t("runtimeActivityMicroCompactPreview")
        : t("runtimeActivityMicroCompactDone"),
      detail: value.split("\n")[0],
    };
  }
  if (
    value.startsWith("Compact ") ||
    value === "Context restored to full view"
  ) {
    return {
      key: "compact",
      status: "done",
      label: value.includes(" preview")
        ? t("runtimeActivityCompactPreview")
        : t("runtimeActivityCompactDone"),
      detail: value.split("\n")[0],
    };
  }
  if (value.startsWith("Saved to memory (")) {
    return {
      key: "memory",
      status: "done",
      label: t("runtimeActivityMemorySaved"),
    };
  }
  return null;
}

function restoreRuntimeActivitiesFromMessages(messages) {
  const byKey = new Map();
  for (const msg of messages || []) {
    if (msg?.role !== "assistant") continue;
    const activity = getRuntimeActivityFromSystemText(msg.content);
    if (!activity) continue;
    if (!isStickyRuntimeActivity(activity)) continue;
    const key = activity.key || "runtime";
    byKey.set(key, {
      id: `runtime-${key}`,
      key,
      status: runtimeActivityStatus(activity),
      label: activity.label || "",
      detail: activity.detail || "",
      timestamp: msg.at || new Date().toISOString(),
    });
  }
  return [...byKey.values()]
    .sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)))
    .slice(0, 3);
}

function getSpecDisplayTitle(spec = {}) {
  return (
    String(spec.summary || "").trim() ||
    String(spec.goal || "")
      .trim()
      .split(/\r?\n/)[0] ||
    "spec"
  );
}

function buildSpecExecuteDisplayText(spec = {}, mode = "direct") {
  const title = getSpecDisplayTitle(spec);
  const filePath = String(spec.filePath || "").trim();
  const actionLabel =
    mode === "plan" ? t("specPlanApproved") : t("specExecuteApproved");
  return [
    `${actionLabel}: ${title}`,
    filePath ? `${t("specPathLabel")}: ${filePath}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function buildSpecExecuteDisplayMessage(spec = {}, mode = "direct") {
  const text = buildSpecExecuteDisplayText(spec, mode);
  return {
    text,
    specExecution: {
      title: getSpecDisplayTitle(spec),
      filePath: String(spec.filePath || "").trim(),
      mode,
    },
  };
}

function createPlanStepMessage(event) {
  const id =
    String(event.messageId || "").trim() ||
    `plan-step-${event.step}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return {
    id,
    role: event.role || "general",
    isComplete: false,
    text: "",
    segments: [],
    skillBadges: [],
    fileChanges: [],
    timestamp: new Date().toISOString(),
    planStep: {
      step: event.step,
      total: event.total,
      role: event.role || "general",
      title: event.title || "",
      model: event.model || "",
      status: "running",
      summary: "",
    },
  };
}

function createPlanOverviewMessage(event, suffix = "") {
  const steps = (event.steps || []).map((s, i) => ({
    index: s.index ?? i + 1,
    title: s.title || "",
    role: s.role || "general",
    status: s.status || "pending",
  }));
  return {
    id: `plan-overview-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    role: "plan-overview",
    text: event.goal || "",
    segments: [],
    skillBadges: [],
    fileChanges: [],
    timestamp: new Date().toISOString(),
    planOverview: {
      goal: event.goal || "",
      steps,
    },
  };
}

function createPlanOverviewFromSteps(goal, steps) {
  return {
    id: `plan-overview-hist-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    role: "plan-overview",
    text: goal || "",
    segments: [],
    skillBadges: [],
    fileChanges: [],
    timestamp: new Date().toISOString(),
    planOverview: {
      goal: goal || "",
      steps: (steps || []).map((s, i) => ({
        index: s.index ?? i + 1,
        title: s.title || "",
        role: s.role || "general",
        status: s.status || "done",
      })),
    },
  };
}

function parseHistoricalPlanSummary(text) {
  const value = String(text || "");
  const pattern = /^\[(DONE|FAILED|RUNNING)\]\s+([A-Za-z0-9_-]+):\s*(.*)$/gm;
  const matches = [...value.matchAll(pattern)];
  if (
    !matches.length ||
    matches[0].index > value.slice(0, matches[0].index).trim().length
  ) {
    return null;
  }

  return matches.map((match, index) => {
    const next = matches[index + 1];
    const bodyStart = match.index + match[0].length;
    const bodyEnd = next ? next.index : value.length;
    const tag = String(match[1] || "").toLowerCase();
    return {
      step: index + 1,
      total: matches.length,
      status: tag === "failed" ? "failed" : tag === "done" ? "done" : "running",
      role: String(match[2] || "general").toLowerCase(),
      title: String(match[3] || "").trim(),
      body: value.slice(bodyStart, bodyEnd).trim(),
    };
  });
}

function createHistoricalPlanStepMessage(block, suffix) {
  const shouldShowBody = block.role === "summarizer";
  return {
    id: `plan-history-${Date.now()}-${suffix}-${block.step}`,
    role: block.role || "general",
    segments:
      shouldShowBody && block.body
        ? [{ type: "text", text: block.body, isStreaming: false }]
        : [],
    skillBadges: [],
    fileChanges: [],
    planStep: {
      step: block.step,
      total: block.total,
      role: block.role || "general",
      title: block.title || "",
      status: block.status || "done",
      summary: "",
    },
  };
}

function createPlanTranscriptMessage(block, suffix) {
  const segments = Array.isArray(block.segments) ? block.segments : [];
  return {
    id: `plan-transcript-${Date.now()}-${suffix}-${block.step || 0}`,
    role: block.role || "general",
    segments,
    skillBadges: [],
    fileChanges: Array.isArray(block.fileChanges) ? block.fileChanges : [],
    usage: normalizeUsage(block.usage),
    planStep: {
      step: block.step,
      total: block.total,
      role: block.role || "general",
      title: block.title || "",
      status: block.status || "done",
      summary: block.summary || "",
    },
  };
}

function hasVisiblePlanStepOutput(message) {
  return (Array.isArray(message?.segments) ? message.segments : []).some(
    (segment) =>
      (segment?.type === "text" || segment?.type === "handoff") &&
      String(segment.text || "").trim(),
  );
}

function enrichPlanRunMessagesFromSection(runMessages, sectionMessages) {
  const sourcesByStep = new Map(
    (Array.isArray(sectionMessages) ? sectionMessages : [])
      .filter((message) => message?.planStep?.step != null)
      .map((message) => [String(message.planStep.step), message]),
  );
  if (!sourcesByStep.size) return runMessages;
  return (Array.isArray(runMessages) ? runMessages : []).map((message) => {
    const step = message?.planStep?.step;
    if (step == null) return message;
    const source = sourcesByStep.get(String(step));
    if (!source) return message;
    const messageFiles = Array.isArray(message.fileChanges)
      ? message.fileChanges
      : [];
    const sourceFiles = Array.isArray(source.fileChanges)
      ? source.fileChanges
      : [];
    return {
      ...message,
      segments: hasVisiblePlanStepOutput(message)
        ? message.segments
        : Array.isArray(source.segments)
          ? source.segments
          : message.segments,
      fileChanges: sourceFiles.length ? sourceFiles : messageFiles,
      usage: source.usage || message.usage || null,
      planStep: {
        ...(message.planStep || {}),
        ...(source.planStep || {}),
        status: source.planStep?.status || message.planStep?.status || "done",
        summary: source.planStep?.summary || message.planStep?.summary || "",
      },
    };
  });
}

function messagePlainText(message) {
  const direct = String(message?.text || message?.content || "").trim();
  if (direct) return direct;
  return (Array.isArray(message?.segments) ? message.segments : [])
    .filter(
      (segment) => segment?.type === "text" || segment?.type === "handoff",
    )
    .map((segment) => String(segment.text || ""))
    .join("")
    .trim();
}

function skillBadgeKey(badge = {}) {
  return `${String(badge.status || "done")}::${String(badge.name || "").trim()}`;
}

function appendUniqueSkillBadges(current = [], next = []) {
  const out = Array.isArray(current) ? [...current] : [];
  const seen = new Set(out.map(skillBadgeKey));
  for (const badge of Array.isArray(next) ? next : []) {
    const key = skillBadgeKey(badge);
    if (!String(badge?.name || "").trim() || seen.has(key)) continue;
    seen.add(key);
    out.push(badge);
  }
  return out;
}

function isStructuredPlanUiMessage(message) {
  return message?.role === "plan-overview" || !!message?.planStep;
}

function isEmptyPlanRunPlaceholderMessage(message) {
  if (!message || message.planStep || message.planOverview) return false;
  const role = String(message.role || "").toLowerCase();
  if (!["general", "agent", "coder", "pending"].includes(role)) return false;
  if (String(message.text || "").trim()) return false;
  if (Array.isArray(message.segments) && message.segments.length > 0)
    return false;
  if (Array.isArray(message.skillBadges) && message.skillBadges.length > 0)
    return false;
  return true;
}

function withoutEmptyPlanRunPlaceholder(messages, activeId) {
  if (!activeId) return messages;
  return (Array.isArray(messages) ? messages : []).filter(
    (message) =>
      message.id !== activeId || !isEmptyPlanRunPlaceholderMessage(message),
  );
}

function getAbortedPlanStepIndexes(messages) {
  return new Set(
    (Array.isArray(messages) ? messages : [])
      .filter(
        (message) =>
          message.isComplete === false && message.planStep?.step != null,
      )
      .map((message) => Number(message.planStep.step) - 1),
  );
}

function collectUiPlanRuns(uiMessages = []) {
  const runs = [];
  let current = null;
  let lastUserText = "";
  for (const message of Array.isArray(uiMessages) ? uiMessages : []) {
    if (message?.role === "you") {
      lastUserText = messagePlainText(message);
      if (current) {
        runs.push(current);
        current = null;
      }
      continue;
    }
    if (message?.role === "plan-overview") {
      if (current) runs.push(current);
      current = { anchorText: lastUserText, messages: [message] };
      continue;
    }
    if (message?.planStep) {
      if (!current) current = { anchorText: lastUserText, messages: [] };
      current.messages.push(message);
      continue;
    }
    if (current) {
      runs.push(current);
      current = null;
    }
  }
  if (current) runs.push(current);
  return runs.filter((run) => run.messages.some(isStructuredPlanUiMessage));
}

function mergeStructuredUiPlans(processedMessages, uiMessages) {
  const runs = collectUiPlanRuns(uiMessages);
  if (!runs.length) return processedMessages;
  let merged = [...processedMessages];
  let searchFrom = 0;
  for (const run of runs) {
    const anchor = String(run.anchorText || "").trim();
    let userIndex = -1;
    if (anchor) {
      userIndex = merged.findIndex((message, index) => {
        if (index < searchFrom || message.role !== "you") return false;
        const text = messagePlainText(message);
        return (
          text === anchor || text.includes(anchor) || anchor.includes(text)
        );
      });
    }
    if (userIndex === -1) {
      userIndex = merged.findIndex(
        (message, index) => index >= searchFrom && message.role === "you",
      );
    }
    if (userIndex === -1) {
      merged = [...merged, ...run.messages];
      searchFrom = merged.length;
      continue;
    }

    const nextUserIndex = merged.findIndex(
      (message, index) => index > userIndex && message.role === "you",
    );
    const sectionEnd = nextUserIndex === -1 ? merged.length : nextUserIndex;
    const section = merged.slice(userIndex + 1, sectionEnd);
    const firstExistingPlanIndex = section.findIndex(isStructuredPlanUiMessage);
    const insertAt =
      firstExistingPlanIndex === -1
        ? sectionEnd
        : userIndex + 1 + firstExistingPlanIndex;
    const planMessages = enrichPlanRunMessagesFromSection(
      run.messages,
      section,
    );
    const before = merged.slice(0, userIndex + 1);
    const afterUserSection = merged
      .slice(userIndex + 1, sectionEnd)
      .filter((message) => !isStructuredPlanUiMessage(message));
    const nextSection = merged.slice(sectionEnd);
    const relativeInsert = Math.max(0, insertAt - (userIndex + 1));
    const rebuiltSection = [
      ...afterUserSection.slice(0, relativeInsert),
      ...planMessages,
      ...afterUserSection.slice(relativeInsert),
    ];
    merged = [...before, ...rebuiltSection, ...nextSection];
    searchFrom = userIndex + rebuiltSection.length + 1;
  }
  return merged;
}

export function AppProvider({ children }) {
  const [state, rawSetState] = useState(initialState);
  const setState = useCallback((updater) => {
    rawSetState((previous) => {
      const next =
        typeof updater === "function" ? updater(previous) : updater;
      if (
        next &&
        next.currentSessionId === previous.currentSessionId &&
        next.currentSessionId &&
        next.messages !== previous.messages
      ) {
        return {
          ...next,
          sessionMessagesById: {
            ...next.sessionMessagesById,
            [next.currentSessionId]: next.messages,
          },
        };
      }
      return next;
    });
  }, []);
  const stateRef = useRef(state);
  stateRef.current = state;

  const activeMsgRef = useRef(null);
  const pendingChangesRef = useRef([]);
  const sessionsLoadPromiseRef = useRef(null);
  const windowsSandboxSetupPromiseRef = useRef(null);
  const scheduledSessionRevisionRef = useRef(null);
  const sessionPagePromisesRef = useRef(new Map());
  const pendingSkillBadgesRef = useRef([]);
  const pendingSkillSegmentsRef = useRef([]);
  const planRunPendingRef = useRef(false);
  const planStepMessagesRef = useRef(new Map());
  const planOverviewMsgRef = useRef(null);
  const planParentMsgRef = useRef(null);
  const activityTimersRef = useRef(new Map());
  const sseRef = useRef(null);
  const sseBatcherRef = useRef(null);
  const reasoningPaintRef = useRef(null);
  useLayoutEffect(() => {
    const paint = reasoningPaintRef.current;
    if (!paint || paint.scheduled) return;
    paint.scheduled = true;
    // The reasoning DOM has committed. Give the browser one paint before
    // releasing subsequent reply text or tool cards to React.
    paint.frame = requestAnimationFrame(() => {
      paint.frame = requestAnimationFrame(paint.release);
    });
  }, [state]);
  const reconnectRef = useRef(null);
  const operationWaitersRef = useRef(new Map());
  const earlyOperationResultsRef = useRef(new Map());
  const sessionOperationsRef = useRef(new Set());
  // Per-session prompt queue: Map<sessionId, Array<{ message, options }>>
  const pendingQueueRef = useRef(new Map());
  const switchSessionRef = useRef(null);
  const drainQueueRef = useRef(null);
  const abortContinueInPlaceRef = useRef(false);
  const abortFnRef = useRef(null);
  const jumpQueuedPromptInFlightRef = useRef(false);

  // Most-recently-visited session ids (most recent last). Used to bound the
  // sessionMessagesById cache: keep the active session + up to 2 other
  // recently visited sessions, evicting the rest when a session is switched.
  // Switching back to an evicted session refetches via loadSessionMessages
  // (see the switchSession/openChatMessage flows), so eviction is safe.
  const sessionVisitOrderRef = useRef([]);

  const pruneSessionMessagesCache = useCallback((nextActiveSessionId) => {
    if (!nextActiveSessionId) return;
    const order = sessionVisitOrderRef.current.filter(
      (id) => id && id !== nextActiveSessionId,
    );
    order.push(nextActiveSessionId);
    sessionVisitOrderRef.current = order;
    setState((prev) => {
      const cache = prev.sessionMessagesById || {};
      const cachedIds = Object.keys(cache);
      if (cachedIds.length <= 3) return prev;
      const keepIds = new Set([nextActiveSessionId]);
      // Fill up to 2 most-recently-visited other sessions.
      for (let i = order.length - 2; i >= 0 && keepIds.size < 3; i -= 1) {
        const id = order[i];
        if (id && cache[id] && !keepIds.has(id)) keepIds.add(id);
      }
      // Never evict a session that is still busy/running.
      for (const id of cachedIds) {
        if (isSessionBusyInState(prev, id)) keepIds.add(id);
      }
      const evicted = cachedIds.filter((id) => !keepIds.has(id));
      if (!evicted.length) return prev;
      const sessionMessagesById = { ...cache };
      for (const id of evicted) delete sessionMessagesById[id];
      return { ...prev, sessionMessagesById };
    });
  }, [setState]);

  const activateSessionView = useCallback(
    (sessionId) => {
      activeMsgRef.current = null;
      pendingChangesRef.current = [];
      pendingSkillBadgesRef.current = [];
      pendingSkillSegmentsRef.current = [];
      planStepMessagesRef.current = new Map();
      planOverviewMsgRef.current = null;
      setState((prev) => activateSession(prev, sessionId));
      pruneSessionMessagesCache(sessionId);
    },
    [pruneSessionMessagesCache, setState],
  );

  const update = useCallback((updates) => {
    setState((prev) => ({ ...prev, ...updates }));
  }, []);

  const addMessage = useCallback((msg, { anchorId = "" } = {}) => {
    const id =
      msg.id || `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const segments =
      Array.isArray(msg.segments) && msg.segments.length > 0
        ? [...msg.segments]
        : msg.text
          ? [
              {
                type: "text",
                text: msg.text,
                isStreaming: msg.isStreaming || false,
              },
            ]
          : [];
    const newMsg = {
      ...msg,
      id,
      segments,
      skillBadges: Array.isArray(msg.skillBadges) ? msg.skillBadges : [],
      fileChanges: [],
    };
    setState((prev) => {
      const messages = placeAcceptedUserMessage(prev.messages, newMsg, anchorId);
      if (newMsg.transientKey === "waiting-response") {
        const index = messages.findIndex((item) => item?.id === id);
        // assistant:start can land before this placeholder is appended and
        // already renders the empty-stream loader. Keeping both shows two.
        if (index >= 0 && isSupersededWaitingResponse(messages, index)) {
          return prev;
        }
      }
      if (newMsg.goalState && prev.currentSessionId) {
        const sessionId = prev.currentSessionId;
        const cached = prev.sessionMessagesById?.[sessionId] || prev.messages;
        return {
          ...prev,
          messages,
          sessionMessagesById: {
            ...prev.sessionMessagesById,
            [sessionId]: placeAcceptedUserMessage(cached, newMsg, anchorId),
          },
        };
      }
      return { ...prev, messages };
    });
    return id;
  }, []);

  const clearRuntimeActivityLater = useCallback(
    (id, delay = DEFAULT_RUNTIME_ACTIVITY_CLEAR_MS) => {
      clearTimeout(activityTimersRef.current.get(id));
      const timer = setTimeout(() => {
        activityTimersRef.current.delete(id);
        setState((prev) => ({
          ...prev,
          runtimeActivities: prev.runtimeActivities.filter(
            (activity) => activity.id !== id,
          ),
        }));
      }, delay);
      activityTimersRef.current.set(id, timer);
    },
    [],
  );

  const upsertRuntimeActivity = useCallback(
    (activity) => {
      const key = activity.key || activity.id || "runtime";
      const id = `runtime-${key}`;
      const clearAfterMs = Number(activity.clearAfterMs);
      const next = {
        id,
        key,
        status: runtimeActivityStatus(activity),
        label: activity.label || "",
        detail: activity.detail || "",
        ...(Number.isFinite(activity.contextPct) ? { contextPct: activity.contextPct } : {}),
        sticky: isStickyRuntimeActivity({ ...activity, key }),
        timestamp: new Date().toISOString(),
      };
      clearTimeout(activityTimersRef.current.get(id));
      activityTimersRef.current.delete(id);
      setState((prev) => ({
        ...prev,
        runtimeActivities: [
          next,
          ...prev.runtimeActivities.filter((item) => item.id !== id),
        ].slice(0, 4),
      }));
      if (next.status !== "running" && !next.sticky) {
        clearRuntimeActivityLater(
          id,
          Number.isFinite(clearAfterMs)
            ? clearAfterMs
            : DEFAULT_RUNTIME_ACTIVITY_CLEAR_MS,
        );
      } else if (next.status === "running" && Number.isFinite(clearAfterMs)) {
        clearRuntimeActivityLater(id, clearAfterMs);
      }
    },
    [clearRuntimeActivityLater],
  );

  const setActiveMsg = useCallback(
    (id) => {
      activeMsgRef.current = id;
      update({ activeMsgId: id });
    },
    [update],
  );

  const loadState = useCallback(async (sessionId, { isAlive = () => true } = {}) => {
    try {
      const [rs, cfg] = await Promise.all([
        api.fetchState(sessionId || stateRef.current.currentSessionId),
        api.fetchConfig().catch(() => null),
      ]);
      if (!isAlive()) return null;
      const reasoningPatch = cfg && rs.modelProfilesEnabled !== true
        ? extractReasoningRuntimePatch(cfg)
        : {};
      const busy = !!rs.busy;
      setState((prev) => ({
        ...prev,
        runtimeState: { ...prev.runtimeState, ...rs, ...reasoningPatch },
        currentSessionId: rs.sessionId || sessionId || prev.currentSessionId,
        sessionRuntimeById: {
          ...prev.sessionRuntimeById,
          [rs.sessionId || sessionId]: {
            ...prev.sessionRuntimeById[rs.sessionId || sessionId],
            ...rs,
            ...reasoningPatch,
          },
        },
        projectCwd: projectNameFromRuntimeState(rs),
        isGeneral: !!rs.isGeneral,
        pendingSpecApproval: rs?.pendingSpecApproval || null,
        pendingReflectApproval: rs?.pendingReflectSkill || null,
        reflectDialogOpen: Boolean(rs?.pendingReflectSkill),
        reflectDialogError: "",
        reflectDialogResult: "",
        dreamDialogOpen: false,
        dreamDialogStatus: "idle",
        dreamDialogResult: null,
        dreamDialogError: "",
        userInputRequest: rs?.pendingUserInput || null,
        busy,
        live: busy,
        stage: busy ? "thinking" : "idle",
        stageLabel: busy ? t("waitingResponse") : "",
        messages: removeTransientMessages(prev.messages, "plan-waiting-review"),
      }));
      return { ...rs, ...reasoningPatch };
    } catch {
      return null;
    }
  }, [update]);

  const loadRuntimeSessions = useCallback(async ({ isAlive = () => true } = {}) => {
    try {
      const result = await api.fetchRuntimeSessions();
      if (!isAlive()) return null;
      if (!result?.sessions) return null;
      setState((prev) => ({
        ...hydrateSessionRuntimes(prev, result.sessions),
        runtimeConnected: true,
      }));
      return result?.sessions || {};
    } catch {
      return null;
    }
  }, []);

  const loadConfigStatus = useCallback(
    async ({ openIfRequired = false, isAlive = () => true } = {}) => {
      try {
        const configStatus = await api.fetchConfigStatus();
        if (!isAlive()) return null;
        update({
          configStatus,
          configOpen:
            openIfRequired && configStatus?.setupRequired
              ? true
              : stateRef.current.configOpen,
        });
        return configStatus;
      } catch {
        return null;
      }
    },
    [update],
  );

  const gitInfoRequestRef = useRef(0);

  const loadGitInfo = useCallback(async ({ isAlive = () => true, sessionId, silent = false } = {}) => {
    const targetSessionId = sessionId || stateRef.current.currentSessionId || null;
    const requestId = ++gitInfoRequestRef.current;
    if (isAlive() && !silent) {
      update({
        gitWorkspace: createGitWorkspaceLoading(targetSessionId || ""),
      });
    }
    try {
      const info = await api.fetchGitInfo(targetSessionId);
      if (!isAlive() || requestId !== gitInfoRequestRef.current) return;
      const currentSessionId = stateRef.current.currentSessionId || "";
      if (
        targetSessionId &&
        currentSessionId &&
        targetSessionId !== currentSessionId
      ) {
        return;
      }
      update({
        gitWorkspace: createGitWorkspaceReady(
          info,
          targetSessionId || currentSessionId,
        ),
      });
    } catch (error) {
      if (!isAlive() || requestId !== gitInfoRequestRef.current) return;
      const currentSessionId = stateRef.current.currentSessionId || "";
      if (
        targetSessionId &&
        currentSessionId &&
        targetSessionId !== currentSessionId
      ) {
        return;
      }
      update({
        gitWorkspace: createGitWorkspaceError(
          String(error?.message || "Unable to load git status"),
          targetSessionId || currentSessionId,
        ),
      });
    }
  }, [update]);

  const loadGitBatch = useCallback(
    async (sessions, { isAlive = () => true, extraDirs = [] } = {}) => {
      const dirs = [
        ...new Set([
          ...(Array.isArray(extraDirs) ? extraDirs : []).filter(
            (dir) => dir && dir !== "__codemini_general__" && dir !== "unknown",
          ),
          ...(sessions || [])
            .filter((s) => !s?.isGeneral)
            .map((s) => s.projectDir)
            .filter(Boolean),
        ]),
      ];
      if (!dirs.length) return;
      try {
        const batch = await api.fetchGitBatch(dirs, { includeWorktrees: true });
        if (isAlive()) update({ gitBatch: batch });
      } catch {}
    },
    [update],
  );

  const loadHistory = useCallback(async ({ isAlive = () => true, sessionId } = {}) => {
    try {
      const history = await api.fetchHistory(
        sessionId || stateRef.current.currentSessionId,
      );
      if (isAlive()) update({ history: Array.isArray(history) ? history : [] });
    } catch {}
  }, [update]);

  const loadSessions = useCallback(
    async (options = {}) => {
      const force = options?.force === true;
      const isAlive = options?.isAlive || (() => true);
      // A forced refresh waits for the current request, then coalesces with
      // other waiters. Older responses can never overwrite a newer snapshot.
      if (force && sessionsLoadPromiseRef.current) await sessionsLoadPromiseRef.current;
      if (!isAlive()) return;
      if (sessionsLoadPromiseRef.current) return sessionsLoadPromiseRef.current;
      if (isAlive()) update({ sessionsLoading: true });
      const promise = (async () => {
        try {
          const snapshot = await api.fetchSessionSidebar();
          if (!isAlive()) return;
          const list = snapshot.sessions || [];
          setState((prev) => ({
            ...prev,
            sessions: mergeSessionPage(prev.sessions, list, Object.keys(snapshot.pages)),
            sessionPages: mergeSessionPageMetadata(prev.sessionPages, snapshot.pages),
            sessionsLoading: false,
          }));
          if (options.includeGit !== false) {
            loadGitBatch(list, {
              isAlive,
              extraDirs: Object.keys(snapshot.pages || {}),
            });
          }
        } catch {
          if (isAlive()) update({ sessionsLoading: false });
        } finally {
          sessionsLoadPromiseRef.current = null;
        }
      })();
      sessionsLoadPromiseRef.current = promise;
      return promise;
    },
    [update, loadGitBatch],
  );

  const loadMoreSessions = useCallback((groupKey) => {
    if (sessionPagePromisesRef.current.has(groupKey)) return sessionPagePromisesRef.current.get(groupKey);
    const page = stateRef.current.sessionPages?.[groupKey];
    if (!page?.hasMore) return Promise.resolve(0);
    setState((prev) => ({ ...prev, sessionPages: { ...prev.sessionPages,
      [groupKey]: { ...prev.sessionPages[groupKey], loading: true, error: false } } }));
    const promise = (async () => {
      try {
        const result = await api.fetchSessionPage(groupKey, page.nextCursor);
        setState((prev) => {
          if (!prev.sessionPages[groupKey]?.loading) return prev;
          return {
            ...prev,
            sessions: mergeSessionPage(prev.sessions, result.sessions),
            sessionPages: {
              ...prev.sessionPages,
              [groupKey]: {
                hasMore: result.hasMore, nextCursor: result.nextCursor,
                expanded: true, loading: false, error: false,
              },
            },
          };
        });
        return result.sessions.length;
      } catch {
        setState((prev) => !prev.sessionPages[groupKey]?.loading ? prev : ({ ...prev, sessionPages: { ...prev.sessionPages,
          [groupKey]: { ...prev.sessionPages[groupKey], loading: false, error: true } } }));
        return null;
      } finally { sessionPagePromisesRef.current.delete(groupKey); }
    })();
    sessionPagePromisesRef.current.set(groupKey, promise);
    return promise;
  }, []);

  const loadSkills = useCallback(async ({ isAlive = () => true } = {}) => {
    try {
      const skills = await api.fetchSkills();
      if (isAlive()) update({ skills: Array.isArray(skills) ? skills : [] });
    } catch {}
  }, [update]);

  // Restore the active-message ref to the last incomplete assistant/plan
  // message so that SSE deltas arriving after a session switch continue
  // the existing bubble instead of creating a new one.
  //
  // When the session is still active (busy status) we also fall back to
  // the last assistant message even when it looks "complete" — agentic
  // loops pause between model calls (isComplete=true, no streaming, no
  // running tools) and the next assistant:start must land on the same
  // bubble. A finished turn is not live just because a background
  // run_subagent or fork_task card is still running.
  function restoreActiveMsgRef(messages, sessionActive = false) {
    activeMsgRef.current = findRestorableActiveMessageId(messages, sessionActive);
  }

  const loadSessionMessages = useCallback(
    async (
      sessionData = null,
      {
        isAlive = () => true,
        sessionId,
        reconcileCached = false,
      } = {},
    ) => {
      const ownerSessionId = sessionId || stateRef.current.currentSessionId;
      if (isAlive()) update({ messagesLoading: true });
      try {
        const data = sessionData || (await api.fetchSessionMessages(ownerSessionId));
        if (!isAlive()) return;
        const messages = Array.isArray(data) ? data : data.messages || [];
        const compactMeta = data?.compact || null;
        const restoredActivities =
          restoreRuntimeActivitiesFromMessages(messages);

        const uiData = sessionData
          ? sessionData.uiMessages || { messages: [] }
          : await api.fetchSessionUiMessages(ownerSessionId).catch(() => []);
        if (!isAlive()) return;
        const uiMessages = Array.isArray(uiData)
          ? uiData
          : Array.isArray(uiData?.messages)
            ? uiData.messages
            : [];
        const commitMessages = (loadedMessages, runtimeActivities) => {
          const cachedMessages =
            stateRef.current.sessionMessagesById?.[ownerSessionId] || [];
          const previewMessages = reconcileCached
            ? reconcileSessionMessages(loadedMessages, cachedMessages)
            : loadedMessages;
          setState((prev) => {
            const latestCachedMessages =
              prev.sessionMessagesById?.[ownerSessionId] || [];
            const nextMessages = reconcileCached
              ? reconcileSessionMessages(
                  loadedMessages,
                  latestCachedMessages,
                )
              : loadedMessages;
            const isVisible = prev.currentSessionId === ownerSessionId;
            return {
              ...prev,
              ...(isVisible
                ? {
                    messages: nextMessages,
                    runtimeActivities,
                  }
                : {}),
              sessionMessagesById: {
                ...prev.sessionMessagesById,
                [ownerSessionId]: nextMessages,
              },
            };
          });
          if (stateRef.current.currentSessionId === ownerSessionId) {
            restoreActiveMsgRef(
              previewMessages,
              ACTIVE_SESSION_STATUSES.has(
                stateRef.current.sessionRuntimeById?.[ownerSessionId]?.status,
              ),
            );
          }
        };
        // Prefer the authoritative Web UI transcript when present.
        // Core session messages are only used as a legacy fallback.
        if (Array.isArray(uiMessages) && uiMessages.length) {
          const changeSets = sessionData
            ? []
            : (await api.fetchSessionChanges(ownerSessionId).catch(() => ({})))
                ?.changes || [];
          if (!isAlive()) return;
          const restored = sanitizeManualAbortMessages(
            repairSettledTranscriptMessages(
              enrichUiMessagesWithScrapbookAttachments(
                settleCompletedPlanToolCards(repairCrewSessionMessages(uiMessages)),
                messages,
              ),
            ),
          );
          const overview = [...restored]
            .reverse()
            .find((m) => m.role === "plan-overview" && m.planOverview);
          planOverviewMsgRef.current = overview?.id || null;
          const overviewIndex = overview
            ? restored.findIndex((message) => message.id === overview.id)
            : -1;
          planStepMessagesRef.current = new Map(
            restored
              .slice(overviewIndex >= 0 ? overviewIndex + 1 : 0)
              .filter((m) => m.planStep?.step != null)
              .map((m) => [String(m.planStep.step), m.id]),
          );
          commitMessages(
            enrichMessageChangeStates(restored, changeSets),
            restoredActivities,
          );
          return;
        }
        if (!messages.length) {
          commitMessages([], []);
          return;
        }
        // Legacy fallback: rebuild segments from core session messages.
        const processed = [];
        let assistantGroup = null;
        const compactBoundary = compactMeta?.boundaryIndex;
        let dividerInserted = compactBoundary == null || compactMeta.duringTurn === true;
        for (let mi = 0; mi < messages.length; mi++) {
          const msg = messages[mi];
          // Insert compact divider at the boundary position
          if (!dividerInserted && mi >= compactBoundary) {
            processed.push({
              id: `msg-compact-divider-${Date.now()}`,
              role: "divider",
              dividerType: "compact",
              text: t("compactDivider"),
              timestamp: compactMeta.timestamp || new Date().toISOString(),
            });
            dividerInserted = true;
          }
          if (msg.role === "user") {
            assistantGroup = null;
            const visibleContent = collapseRenderedSkillPrompt(
              msg.content || "",
            );
            processed.push({
              id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}-u${processed.length}`,
              role: "you",
              segments: [
                { type: "text", text: visibleContent, isStreaming: false },
              ],
              attachments: parseUserBannerAttachmentsFromModelContent(msg.model_content),
              skillBadges: skillBadgesFromSessionMessage(msg),
              fileChanges: [],
              ...(msg.memoryInject && typeof msg.memoryInject === "object"
                ? { memoryInject: msg.memoryInject }
                : {}),
            });
          } else if (msg.role === "assistant") {
            const responseStatus = String(
              msg.responseStatus || msg.response_status || "",
            ).toLowerCase();
            if (responseStatus === "error") {
              assistantGroup = null;
              if (isAbortRelatedText(msg.content || "")) {
                const folded = markPreviousAssistantManualAborted(processed);
                processed.length = 0;
                processed.push(...folded);
                continue;
              }
              processed.push({
                id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}-e${processed.length}`,
                role: "error",
                text: msg.content || "",
                segments: [
                  {
                    type: "text",
                    text: msg.content || "",
                    isStreaming: false,
                  },
                ],
                skillBadges: [],
                fileChanges: [],
                timestamp: msg.at || new Date().toISOString(),
                responseStatus,
                retryPrompt: msg.retryPrompt || msg.retry_prompt || "",
                retryable:
                  responseStatus === "error" &&
                  Boolean(
                    String(msg.retryPrompt || msg.retry_prompt || "").trim(),
                  ),
              });
              continue;
            }

            const hiddenActivity = getRuntimeActivityFromSystemText(
              msg.content,
            );
            if (hiddenActivity && isReflectSystemSummaryText(msg.content)) {
              assistantGroup = null;
              continue;
            }

            if (
              Array.isArray(msg.planTranscript) &&
              msg.planTranscript.length
            ) {
              const lastUser = [...processed]
                .reverse()
                .find((m) => m.role === "you");
              const goal =
                msg.planGoal ||
                (lastUser
                  ? (lastUser.segments || [])
                      .filter((s) => s.type === "text")
                      .map((s) => s.text)
                      .join(" ") ||
                    lastUser.text ||
                    ""
                  : "");
              const planRun = planRunFromTranscript(goal, msg.planTranscript);
              if (!assistantGroup) {
                assistantGroup = {
                  id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}-a${processed.length}`,
                  role: "general",
                  sdkProvider: msg.sdkProvider || "",
                  model: msg.model || "",
                  segments: [],
                  skillBadges: [],
                  fileChanges: [],
                };
                processed.push(assistantGroup);
              }
              const existingTools = (assistantGroup.segments || []).find(
                (segment) => segment.type === "tools",
              );
              const planCard = {
                id: `create_plan-history-${processed.length}`,
                name: "create_plan",
                status: planRun.phase === "incomplete" ? "incomplete" : "done",
                displayName: planRun.phase === "incomplete" ? "Plan · 未完成" : "Plan · 完成",
                arguments: { goal },
                planRun,
              };
              if (existingTools) {
                existingTools.cards = [
                  ...(existingTools.cards || []).filter(
                    (card) =>
                      String(card?.name || "").toLowerCase() !== "create_plan",
                  ),
                  planCard,
                ];
              } else {
                assistantGroup.segments = [
                  ...(assistantGroup.segments || []),
                  { type: "tools", cards: [planCard] },
                ];
              }
              if (msg.content && !isAbortRelatedText(msg.content)) {
                assistantGroup.segments.push({
                  type: "text",
                  text: msg.content,
                  isStreaming: false,
                });
              }
              assistantGroup.usage = mergeUsage(assistantGroup.usage, msg.usage);
              continue;
            }

            const planBlocks = parseHistoricalPlanSummary(msg.content);
            if (planBlocks?.length) {
              assistantGroup = null;
              const lastUser = [...processed]
                .reverse()
                .find((m) => m.role === "you");
              const goal =
                msg.planGoal ||
                (lastUser
                  ? (lastUser.segments || [])
                      .filter((s) => s.type === "text")
                      .map((s) => s.text)
                      .join(" ") ||
                    lastUser.text ||
                    ""
                  : "");
              processed.push(createPlanOverviewFromSteps(goal, planBlocks));
              const summaryBlock =
                [...planBlocks]
                  .reverse()
                  .find((block) => block.role === "summarizer") ||
                planBlocks[planBlocks.length - 1];
              processed.push(
                createHistoricalPlanStepMessage(
                  {
                    ...summaryBlock,
                    step: 1,
                    total: 1,
                    role: summaryBlock.role || "summarizer",
                  },
                  processed.length,
                ),
              );
              continue;
            }

            if (!assistantGroup) {
              assistantGroup = {
                id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}-a${processed.length}`,
                role: "general",
                sdkProvider: msg.sdkProvider || "",
                model: msg.model || "",
                segments: [],
                skillBadges: [],
                fileChanges: [],
              };
              processed.push(assistantGroup);
            }
            if (!assistantGroup.sdkProvider && msg.sdkProvider)
              assistantGroup.sdkProvider = msg.sdkProvider;
            if (!assistantGroup.model && msg.model)
              assistantGroup.model = msg.model;
            if (Array.isArray(msg.fileChanges) && msg.fileChanges.length) {
              assistantGroup.fileChanges = [
                ...(assistantGroup.fileChanges || []),
                ...msg.fileChanges,
              ];
            }
            assistantGroup.usage = mergeUsage(assistantGroup.usage, msg.usage);
            const reasoningText = getMessageReasoningText(msg);
            if (reasoningText) {
              assistantGroup.segments.push({
                type: "thinking",
                text: reasoningText,
                isStreaming: false,
                startedAt: msg.reasoningStartedAt || msg.at || null,
                endedAt: msg.reasoningEndedAt || msg.at || null,
                durationMs: Number.isFinite(Number(msg.reasoningDurationMs))
                  ? Number(msg.reasoningDurationMs)
                  : null,
              });
            }
            if (msg.content && !isAbortRelatedText(msg.content))
              assistantGroup.segments.push({
                type: "text",
                text: msg.content,
                isStreaming: false,
              });
            if (msg.taskReconciliation) {
              assistantGroup.segments = applyTaskReconciliationSnapshot(assistantGroup, msg.taskReconciliation).segments;
            }
            if (msg.toolCalls && msg.toolCalls.length) {
              const cards = msg.toolCalls.map((tc) => ({
                id: tc.id,
                name: tc.function?.name || tc.name || "tool",
                arguments: tc.function?.arguments || tc.arguments || {},
                status: tc.status || "done",
                durationMs: tc.durationMs,
                summary: tc.summary || "",
                result: "",
                ...(tc.resultMeta ? { resultMeta: tc.resultMeta } : {}),
                ...(tc.fileChange ? { fileChange: tc.fileChange } : {}),
                ...(Array.isArray(tc.fileChanges) && tc.fileChanges.length
                  ? { fileChanges: tc.fileChanges }
                  : {}),
              }));
              assistantGroup.segments.push({
                type: "tools",
                cards,
              });
            }
          } else if (msg.role === "tool" && assistantGroup) {
            const toolId = msg.toolCallId || msg.tool_call_id;
            if (!toolId) continue;
            for (const seg of assistantGroup.segments) {
              if (seg.type !== "tools") continue;
              const card = seg.cards.find((c) => c.id === toolId);
              if (!card) continue;
              if (msg.toolSummary) card.summary = msg.toolSummary;
              if (msg.toolDurationMs != null)
                card.durationMs = msg.toolDurationMs;
              if (msg.toolStatus === "error") card.status = "error";
              if (msg.toolStatus === "blocked") card.status = "blocked";
              if (msg.toolStatus === "incomplete") card.status = "incomplete";
              if (msg.toolResultMeta) card.resultMeta = msg.toolResultMeta;
              if (msg.content) card.result = msg.content;
              const change = msg.toolFileChange?.path
                ? msg.toolFileChange
                : null;
              if (change?.path) {
                card.fileChange = change;
              }
              if (
                Array.isArray(msg.toolFileChanges) &&
                msg.toolFileChanges.length
              ) {
                card.fileChanges = msg.toolFileChanges;
                assistantGroup.fileChanges = appendUniqueFileChanges(
                  assistantGroup.fileChanges,
                  msg.toolFileChanges,
                );
              } else if (change?.path) {
                assistantGroup.fileChanges = appendUniqueFileChanges(
                  assistantGroup.fileChanges,
                  [change],
                );
              }
              break;
            }
          }
        }
        const changeSets = sessionData
          ? []
          : (await api.fetchSessionChanges(ownerSessionId).catch(() => ({})))?.changes || [];
        if (!isAlive()) return;

        const uiPlanOverview = uiMessages.find(
          (m) => m.role === "plan-overview" && m.planOverview?.goal,
        );
        if (uiPlanOverview) {
          for (let i = 0; i < processed.length; i++) {
            const m = processed[i];
            if (m.role === "plan-overview" && m.planOverview) {
              processed[i] = {
                ...m,
                planOverview: {
                  ...m.planOverview,
                  goal: uiPlanOverview.planOverview.goal || m.planOverview.goal,
                  steps: m.planOverview.steps.map((s, j) => {
                    const uiStep = uiPlanOverview.planOverview.steps?.[j];
                    if (
                      uiStep &&
                      uiStep.status &&
                      uiStep.status !== "pending"
                    ) {
                      return { ...s, status: uiStep.status };
                    }
                    return s;
                  }),
                },
              };
              break;
            }
          }
        }

        const restored = sanitizeManualAbortMessages(
          repairSettledTranscriptMessages(
            settleCompletedPlanToolCards(
              repairCrewSessionMessages(
                mergeAlignedAssistantSkillContext(
                  alignSessionAssistantMessages(
                    mergeAlignedUserContext(
                      alignSessionUserMessages(
                        mergeStructuredUiPlans(processed, uiMessages),
                        uiMessages,
                      ),
                      uiMessages,
                    ),
                    uiMessages,
                  ),
                  uiMessages,
                ),
              ),
            ),
          ),
        );
        const overview = [...restored]
          .reverse()
          .find((m) => m.role === "plan-overview" && m.planOverview);
        planOverviewMsgRef.current = overview?.id || null;
        planStepMessagesRef.current = new Map(
          restored
            .filter((m) => m.planStep?.step != null)
            .map((m) => [String(m.planStep.step), m.id]),
        );

        const enrichedMessages = enrichMessageChangeStates(restored, changeSets);
        commitMessages(enrichedMessages, restoredActivities);
      } catch {
      } finally {
        if (isAlive()) update({ messagesLoading: false });
      }
    },
    [update],
  );

  const handleEvent = useCallback(
    (event) => {
      if (!event?.type) return;
      if (isProjectIndexEvent(event)) return;
      const s = stateRef.current;
      if (event.type === "connected") {
        setState((prev) => ({ ...reduceSessionEvent(prev, event), runtimeConnected: true }));
      }
      if (event.type === "connected" || (event.type === "agent-terminals:changed" && event.sessionId === s.currentSessionId)) {
        setState((prev) => ({ ...prev, agentTerminalRevision: (prev.agentTerminalRevision || 0) + 1 }));
      }
      if (event.type === "agent-terminals:changed") return;
      const scheduledChange = event.type === 'scheduled:changed' ? event : event.type === 'connected' ? event.scheduled : null;
      if (scheduledChange) {
        const revision = `${scheduledChange.revision}:${scheduledChange.workerRunning}`;
        if (revision !== s.scheduledRevision) update({ scheduledRevision: revision });
        if (scheduledSessionRevisionRef.current !== scheduledChange.sessionRevision) {
          scheduledSessionRevisionRef.current = scheduledChange.sessionRevision;
          void loadSessions({ force: true, includeGit: false });
        }
        if (event.type === 'scheduled:changed') return;
      }
      if (event.type === "submit:done" && event.operationId) {
        const result = event.result || {};
        const key = operationKey(event.sessionId, event.operationId);
        const waiter = operationWaitersRef.current.get(key);
        if (waiter) {
          operationWaitersRef.current.delete(key);
          if (result.type === "error") {
            waiter.reject(reportedOperationError(result.text || t("actionFailed")));
          } else {
            waiter.resolve(result);
          }
        } else {
          earlyOperationResultsRef.current.set(key, result);
          setTimeout(() => {
            earlyOperationResultsRef.current.delete(key);
          }, 30000);
        }
      }
      if (event.sessionId) {
        setState((prev) => {
          const reduced = reduceSessionEvent(prev, event);
          // Keep raw messages aligned with the transcript cache so later
          // UI-only mutations do not wipe shared-reducer updates.
          if (
            event.sessionId === reduced.currentSessionId &&
            Array.isArray(reduced.sessionMessagesById?.[event.sessionId])
          ) {
            return {
              ...reduced,
              messages: reduced.sessionMessagesById[event.sessionId],
            };
          }
          return reduced;
        });
        const isCrossSessionUiEvent =
          event.type === "session:title" ||
          event.type === "session:title_status";
        if (
          event.sessionId !== stateRef.current.currentSessionId &&
          !isCrossSessionUiEvent
        ) {
          return;
        }
      }
      // The shared transcript reducer has already routed delegated events.
      // Do not apply them to the main composer's activity or active message.
      if (String(event.parentToolCallId || "").trim()) return;
      const activeId = activeMsgRef.current;

      switch (event.type) {
        case "connected":
          break;

        case "submit:rejected": {
          // A prompt answered 202 while waiting for a pool slot, then found the
          // session busy when it started. Put it back at the front of the
          // composer queue so it is sent once the session is free. Prompts
          // rejected synchronously get a 409 and are re-queued by submit().
          const rejectedSessionId = String(event.sessionId || "").trim();
          const rejectedId = String(event.messageId || "").trim();
          if (!rejectedId || rejectedSessionId !== stateRef.current.currentSessionId) break;
          const bubble = (stateRef.current.messages || []).find(
            (message) => message.id === rejectedId && message.role === "you",
          );
          if (!bubble) break;
          const queue = pendingQueueRef.current.get(rejectedSessionId) || [];
          const nextQueue = [
            {
              message: {
                text: String(bubble.text || event.text || ""),
                skillNames: [],
                attachmentIds: [],
                dismissedAlwaysSkills: [],
                fileReferences: Array.isArray(bubble.fileReferences) ? bubble.fileReferences : [],
              },
              options: { __queued: true, priority: false },
            },
            ...queue,
          ];
          pendingQueueRef.current.set(rejectedSessionId, nextQueue);
          setState((prev) => ({
            ...prev,
            messages: prev.messages.filter((message) => message.id !== rejectedId),
            pendingQueues: {
              ...prev.pendingQueues,
              [rejectedSessionId]: nextQueue.map((item) => String(item.message.text || "")),
            },
          }));
          break;
        }

        case "assistant:start": {
          if (Number.isFinite(event.resumedContextPct)) {
            upsertRuntimeActivity({
              key: "compact",
              status: "running",
              label: t("runtimeActivityCompactResuming"),
              contextPct: event.resumedContextPct,
            });
          }
          if (
            s.currentView !== "chat" &&
            s.currentView !== "sessions" && s.currentView !== "activity"
          )
            update({ currentView: "chat" });
          setState((prev) => ({
            ...prev,
            messages: removeTransientMessages(
              prev.messages,
              "waiting-response",
            ),
          }));
          if (planRunPendingRef.current) {
            const serverId = String(event.messageId || "").trim();
            if (serverId) {
              const activePlanId = activeMsgRef.current;
              if (activePlanId && activePlanId !== serverId) {
                for (const [step, id] of [
                  ...planStepMessagesRef.current.entries(),
                ]) {
                  if (id === activePlanId) {
                    planStepMessagesRef.current.set(step, serverId);
                  }
                }
              }
              setActiveMsg(serverId);
            }
            update({
              stage: "thinking",
              busy: true,
              live: true,
              stageLabel: t("thinking"),
            });
            break;
          }
          planParentMsgRef.current = null;
          const requestedId = event.messageId || activeId;
          const requested = (s.messages || []).find(
            (message) => message.id === requestedId,
          );
          const msgId =
            requested?.manualAborted === true ? event.messageId : requestedId;
          if (msgId && requested?.manualAborted !== true) setActiveMsg(msgId);
          const pendingSkillBadges = pendingSkillBadgesRef.current;
          pendingSkillBadgesRef.current = [];
          const pendingSkillSegments = pendingSkillSegmentsRef.current;
          pendingSkillSegmentsRef.current = [];
          if (
            msgId &&
            requested?.manualAborted !== true &&
            (pendingSkillBadges.length || pendingSkillSegments.length)
          ) {
            setState((prev) => ({
              ...prev,
              messages: prev.messages.map((m) =>
                m.id === msgId
                  ? {
                      ...m,
                      isComplete: false,
                      skillBadges: appendUniqueSkillBadges(
                        m.skillBadges || [],
                        pendingSkillBadges,
                      ),
                      segments: pendingSkillSegments.length
                        ? [
                            ...pendingSkillSegments,
                            ...(Array.isArray(m.segments) ? m.segments : []),
                          ]
                        : m.segments,
                    }
                  : m,
              ),
            }));
          }
          update({
            stage: "thinking",
            busy: true,
            live: true,
            stageLabel: t("thinking"),
          });
          break;
        }

        case "assistant:delta": {
          update({
            stage: "streaming",
            live: true,
            stageLabel: t("streaming"),
          });
          break;
        }

        case "assistant:reasoning_delta": {
          update({ stage: "thinking", live: true, stageLabel: t("thinking") });
          break;
        }

        case "assistant:tool_call_delta":
        case "tool:start": {
          const toolName = String(event.name || event.toolName || "")
            .toLowerCase()
            .replace(/\(.*$/, "");
          const crewActive = Boolean(stateRef.current.runtimeState?.crewActive);
          update({
            stage: "tooling",
            live: true,
            stageLabel:
              crewActive && toolName === "land_workers"
                ? t("crewPhaseMerging")
                : t("tooling"),
          });
          break;
        }

        case "assistant:response": {
          break;
        }

        case "harness:decision":
        case "harness:route":
        case "harness:context": {
          setState((prev) => ({
            ...prev,
            harnessRevision: Number(prev.harnessRevision || 0) + 1,
          }));
          break;
        }

        case "assistant:usage": {
          break;
        }

        case "tool:end": {
          const eventChanges =
            Array.isArray(event.fileChanges) && event.fileChanges.length
              ? event.fileChanges
              : event.fileChange
                ? [event.fileChange]
                : [];
          if (eventChanges.length) {
            pendingChangesRef.current = [
              ...pendingChangesRef.current,
              ...eventChanges,
            ];
          }
          break;
        }

        case "tool:result":
        case "tool:error":
        case "tool:blocked": {
          break;
        }

        case "system_tool:start": {
          addMessage({
            role: "system",
            text: `${event.name || "System"}: ${event.summary || ""}`,
            timestamp: new Date().toISOString(),
          });
          break;
        }

        case "plan:steps": {
          const steps = (event.steps || []).map((s, i) => ({
            index: s.index ?? i,
            title: s.title,
            role: s.role,
            status: "pending",
          }));
          planRunPendingRef.current = true;
          planStepMessagesRef.current = new Map();
          planOverviewMsgRef.current = null;
          const parentId = activeId || planParentMsgRef.current;
          planParentMsgRef.current = parentId;
          if (parentId) setActiveMsg(parentId);
          setState((prev) => ({
            ...prev,
            planSteps: steps,
            messages: withoutEmptyPlanRunPlaceholder(
              removeTransientMessages(prev.messages, "waiting-response"),
              activeId,
            ),
          }));
          break;
        }

        case "plan:progress":
        case "plan:step_start":
        case "plan:step_done": {
          planRunPendingRef.current = true;
          const parentId =
            planParentMsgRef.current ||
            activeMsgRef.current ||
            String(event.messageId || "").trim();
          if (parentId) {
            planParentMsgRef.current = parentId;
            setActiveMsg(parentId);
          }
          setState((prev) => ({
            ...prev,
            planSteps: prev.planSteps.map((step, index) =>
              index === event.step - 1
                ? {
                    ...step,
                    status:
                      event.status ||
                      (event.type === "plan:step_start"
                        ? "running"
                        : step.status),
                    ...(event.model ? { model: event.model } : {}),
                  }
                : step,
            ),
          }));
          if (event.type === "plan:step_start" && stateRef.current.busy) {
            update({
              stage: "tooling",
              busy: true,
              live: true,
              stageLabel: `${event.role || "agent"}: ${event.title || ""}`.trim(),
            });
          }
          if (event.type === "plan:step_done" && !stateRef.current.busy) {
            update({
              stage: "idle",
              stageLabel: "",
            });
          }
          break;
        }

        case "spec:pending_approval": {
          update({ pendingSpecApproval: event.spec || null });
          break;
        }

        case "spec:approval_cleared": {
          update({ pendingSpecApproval: null });
          break;
        }

        case "reflect:pending_approval": {
          update({
            pendingReflectApproval: event.draft || null,
            reflectDialogOpen: true,
            reflectDialogError: "",
            reflectDialogResult: "",
          });
          break;
        }

        case "reflect:approval_cleared": {
          update({
            pendingReflectApproval: null,
            reflectDialogOpen: false,
            reflectDialogError: "",
            reflectDialogResult: "",
          });
          break;
        }

        case "skill:start": {
          if (!activeId) {
            pendingSkillSegmentsRef.current = addSkillToSegments(
              pendingSkillSegmentsRef.current,
              event,
            );
          }
          break;
        }
        case "skill:end": {
          if (!activeId) {
            pendingSkillSegmentsRef.current = updateSkillInSegments(
              pendingSkillSegmentsRef.current,
              event.name,
              (segment) => ({
                ...segment,
                status: "done",
                endedAt: event.endedAt || new Date().toISOString(),
              }),
            );
          }
          break;
        }
        case "skill:error": {
          if (!activeId) {
            pendingSkillSegmentsRef.current = updateSkillInSegments(
              pendingSkillSegmentsRef.current,
              event.name,
              (segment) => ({
                ...segment,
                status: "error",
                summary: event.summary,
                endedAt: event.endedAt || new Date().toISOString(),
              }),
            );
          }
          break;
        }
        case "skill:auto-selected":
        case "skill:always": {
          const names = (event.names || []).join(", ");
          const badge = {
            name: names,
            status: event.type === "skill:always" ? "always" : "selected",
            startedAt: event.startedAt || new Date().toISOString(),
          };
          if (!names) break;
          if (!activeId) {
            pendingSkillBadgesRef.current = appendUniqueSkillBadges(
              pendingSkillBadgesRef.current,
              [badge],
            );
          } else {
            setState((prev) => ({
              ...prev,
              messages: prev.messages.map((m) =>
                m.id === activeId
                  ? {
                      ...m,
                      skillBadges: appendUniqueSkillBadges(
                        m.skillBadges || [],
                        [badge],
                      ),
                    }
                  : m,
              ),
            }));
          }
          // Also attach to the last user message so the badge appears on
          // the user's own bubble alongside the assistant response.
          setState((prev) => {
            let lastUserIdx = -1;
            for (let i = prev.messages.length - 1; i >= 0; i--) {
              if (prev.messages[i].role === "you") { lastUserIdx = i; break; }
            }
            if (lastUserIdx === -1) return prev;
            return {
              ...prev,
              messages: prev.messages.map((m, i) =>
                i === lastUserIdx
                  ? {
                      ...m,
                      skillBadges: appendUniqueSkillBadges(
                        m.skillBadges || [],
                        [badge],
                      ),
                    }
                  : m,
              ),
            };
          });
          break;
        }

        case "hook:start": {
          const hookEvent = {
            ...buildHookSegmentEvent(event),
            startedAt: event.startedAt || new Date().toISOString(),
          };
          if (!activeId) {
            pendingSkillSegmentsRef.current = addSkillToSegments(
              pendingSkillSegmentsRef.current,
              hookEvent,
            );
          } else {
            setState((prev) => ({
              ...prev,
              messages: prev.messages.map((m) =>
                m.id === activeId
                  ? {
                      ...m,
                      segments: addSkillToSegments(m.segments || [], hookEvent),
                    }
                  : m,
              ),
            }));
          }
          break;
        }
        case "hook:end":
        case "hook:error": {
          const hookEvent = buildHookSegmentEvent(event);
          const status =
            event.type === "hook:error" ||
            event.decision === "deny" ||
            event.ok === false
              ? "error"
              : "done";
          const updater = (segment) => ({
            ...segment,
            kind: "hook",
            event: hookEvent.event || segment.event,
            source: hookEvent.source || segment.source,
            sourceLabel: hookEvent.sourceLabel || segment.sourceLabel,
            toolName: hookEvent.toolName || segment.toolName,
            matcher: hookEvent.matcher || segment.matcher,
            command: hookEvent.command || segment.command,
            status,
            summary:
              event.reason ||
              event.summary ||
              event.command ||
              segment.summary,
            reason: event.reason || segment.reason,
            decision: event.decision || segment.decision,
            additionalContext: event.additionalContext || segment.additionalContext,
            execution: event.execution && typeof event.execution === "object"
              ? event.execution
              : segment.execution,
            endedAt: event.endedAt || new Date().toISOString(),
          });
          if (!activeId) {
            pendingSkillSegmentsRef.current = updateSkillInSegments(
              pendingSkillSegmentsRef.current,
              hookEvent.name,
              updater,
            );
          } else {
            setState((prev) => ({
              ...prev,
              messages: prev.messages.map((m) =>
                m.id === activeId
                  ? {
                      ...m,
                      segments: updateSkillInSegments(
                        m.segments || [],
                        hookEvent.name,
                        updater,
                      ),
                    }
                  : m,
              ),
            }));
          }
          break;
        }

        case "compact:skipped":
          clearRuntimeActivityLater("runtime-compact", 0);
          break;

        case "compact:start":
          if (event.duringTurn) update({ stage: "thinking", stageLabel: t("thinking") });
          upsertRuntimeActivity({
            key: "compact",
            status: "running",
            label: t("runtimeActivityCompacting"),
            contextPct: event.beforePct,
          });
          break;

        case "compact:auto":
          if (event.duringTurn) {
            clearRuntimeActivityLater("runtime-compact", 0);
            break;
          }
          upsertRuntimeActivity({
            key: "compact",
            status: "done",
            label: t("runtimeActivityCompactDone"),
          });
          break;

        case "compact:aggressive-prune":
          // Keep the beta prune silent in the activity strip; savings already
          // show up in the normal compact / usage UI.
          break;

        case "dream:auto":
        case "dream:complete":
          // Automatic dream consolidation stays silent in the Web UI.
          break;

        case "change:undone": {
          const result = event.result || {};
          const ids =
            Array.isArray(result.changeSetIds) && result.changeSetIds.length
              ? result.changeSetIds
              : result.changeSetId
                ? [result.changeSetId]
                : [];
          if (ids.length) {
            setState((prev) => ({
              ...prev,
              messages: markMessagesChangesReverted(prev.messages, ids),
            }));
          }
          if (event.sessionId) {
            void loadGitInfo({ sessionId: event.sessionId });
          }
          break;
        }

        case "submit:done": {
          const result = event.result || {};
          const crewActive = Boolean(stateRef.current.runtimeState?.crewActive);
          if (activeId && pendingChangesRef.current.length) {
            const activeMessage = stateRef.current.messages.find(
              (message) => message.id === activeId,
            );
            const shouldAttachPendingChanges =
              !crewActive ||
              shouldShowCrewModeFileChanges(activeMessage, { crewActive });
            if (shouldAttachPendingChanges) {
              setState((prev) => ({
                ...prev,
                messages: prev.messages.map((m) =>
                  m.id === activeId
                    ? {
                        ...m,
                        fileChanges: appendUniqueFileChanges(
                          m.fileChanges,
                          pendingChangesRef.current,
                        ),
                      }
                    : m,
                ),
              }));
            }
            pendingChangesRef.current = [];
          }
          if (activeId) {
            setState((prev) => ({
              ...prev,
              ...(() => {
                const activeMessage = prev.messages.find(
                  (m) => m.id === activeId,
                );
                const activePlanStep = activeMessage?.planStep;
                const activeStepNumber = Number(activePlanStep?.step);
                const shouldSettlePlanStep =
                  activePlanStep &&
                  Number.isFinite(activeStepNumber) &&
                  !isCompletedStatus(activePlanStep.status);
                const settledStatus =
                  result.type === "error" ? "failed" : "done";
                return {
                  planSteps: shouldSettlePlanStep
                    ? prev.planSteps.map((step, index) =>
                        index === activeStepNumber - 1 &&
                        !isCompletedStatus(step.status)
                          ? { ...step, status: settledStatus }
                          : step,
                      )
                    : prev.planSteps,
                  messages: prev.messages.map((m) => {
                    if (
                      shouldSettlePlanStep &&
                      m.id === planOverviewMsgRef.current &&
                      m.planOverview
                    ) {
                      return {
                        ...m,
                        planOverview: {
                          ...m.planOverview,
                          steps: m.planOverview.steps.map((step, index) =>
                            index === activeStepNumber - 1 &&
                            !isCompletedStatus(step.status)
                              ? { ...step, status: settledStatus }
                              : step,
                          ),
                        },
                      };
                    }
                    if (m.id !== activeId) return m;
                    const segments = finishThinkingSegments(
                      m.segments || [],
                    ).map((seg) =>
                      seg.type === "text"
                        ? { ...seg, isStreaming: false }
                        : seg,
                    );
                    return {
                      ...m,
                      isComplete: true,
                      segments,
                      ...(isAbortRelatedResult(result)
                        ? { responseStatus: "aborted" }
                        : {}),
                      planStep: shouldSettlePlanStep
                        ? {
                            ...(m.planStep || {}),
                            status: settledStatus,
                            summary:
                              m.planStep?.summary ||
                              (settledStatus === "failed" ? "Failed" : ""),
                          }
                        : m.planStep,
                    };
                  }),
                };
              })(),
            }));
          }
          if (result.type === "system" && result.text) {
            const activity = getRuntimeActivityFromSystemText(result.text);
            if (activity) upsertRuntimeActivity(activity);
            if (/^Plan revised\./i.test(result.text)) {
              addMessage({
                role: "agent",
                text: t("planReviewRevisedAssistant"),
                timestamp: new Date().toISOString(),
              });
            } else if (
              !stateRef.current.pendingSpecApproval &&
              !stateRef.current.pendingReflectApproval &&
              !isPlanSystemSummaryText(result.text) &&
              !isReflectSystemSummaryText(result.text) &&
              !isDreamSystemSummaryText(result.text)
            ) {
              addMessage({
                role: "system",
                text: result.text,
                timestamp: new Date().toISOString(),
              });
            }
          }
          if (
            result.type === "error" &&
            result.text &&
            !isAbortRelatedResult(result) &&
            !s.reflectDialogOpen &&
            !s.dreamDialogOpen
          ) {
            addMessage({
              role: "error",
              text: `Failed: ${result.text}`,
              id: result.errorMessageId,
              timestamp: new Date().toISOString(),
              responseStatus: "error",
              retryPrompt: result.retryPrompt || "",
              retryable: Boolean(result.errorMessageId || String(result.retryPrompt || "").trim()),
            });
          }
          if (isAbortRelatedResult(result) && result.text && !activeId) {
            setState((prev) => ({
              ...prev,
              messages: markPreviousAssistantManualAborted(prev.messages),
            }));
          }
          setState((prev) => ({
            ...prev,
            messages: removeEmptyAssistantPlaceholders(prev.messages, { turnFinished: true }),
          }));
          setActiveMsg(null);
          planRunPendingRef.current = false;
          planStepMessagesRef.current = new Map();
          planOverviewMsgRef.current = null;
          planParentMsgRef.current = null;
          setState((prev) => ({
            ...prev,
            stage: "idle",
            busy: false,
            live: false,
            stageLabel: "",
            messages: removeTransientMessages(
              prev.messages,
              stateRef.current.pendingSpecApproval
                ? "waiting-response"
                : ["waiting-response", "plan-waiting-review"],
            ),
          }));
          loadHistory();
          loadSessions({ force: true });
          loadGitInfo({
            sessionId: stateRef.current.currentSessionId,
          });
          const rs = stateRef.current.runtimeState;
          if (rs?.sessionId && stateRef.current.currentView === "chat") {
            updateRoute("chat", rs.sessionId, { replace: true });
          }
          // HTTP 202 returns before the turn finishes, so queued prompts wait
          // here. Jump drains itself after its continue-in-place abort; a
          // plain stop stays in the same session and drains below (the server
          // holds the next prompt until the stopped turn has unwound).
          if (
            isAbortRelatedResult(result) &&
            (result.crewWake ||
              abortContinueInPlaceRef.current === true ||
              jumpQueuedPromptInFlightRef.current === true)
          ) {
            if (result.crewWake) {
              void api.drainCrewPendingWakes?.(
                event.sessionId || s.currentSessionId,
              );
            }
            break;
          }
          const doneSessionId = event.sessionId || s.currentSessionId;
          // reduceSessionEvent already ran in setState, but stateRef still
          // has the pre-render snapshot (status=running). Drain against the
          // reduced runtime or the queued follow-up thinks the turn is busy.
          const reduced = reduceSessionEvent(stateRef.current, event);
          const turnBusy = isSessionBusyInState(reduced, doneSessionId);
          stateRef.current = {
            ...reduced,
            busy: turnBusy,
            live: turnBusy,
            stage: turnBusy ? stateRef.current.stage : "idle",
            stageLabel: turnBusy ? stateRef.current.stageLabel : "",
          };
          const queued = pendingQueueRef.current.get(doneSessionId) || [];
          if (queued.length) {
            drainQueueRef.current?.(doneSessionId);
          } else if (!isAbortRelatedResult(result)) {
            void api.drainCrewPendingWakes?.(doneSessionId);
          }
          break;
        }

        case "mode:changed": {
          const rs = event;
          update({
            runtimeState: {
              ...stateRef.current.runtimeState,
              mode: rs.mode,
              ...rs,
            },
          });
          break;
        }

        case "crew:wake": {
          if (event.pending) break;
          planParentMsgRef.current = null;
          planRunPendingRef.current = false;
          setActiveMsg(null);
          break;
        }

        case "crew:workers_changed": {
          update({
            runtimeState: {
              ...stateRef.current.runtimeState,
              crewWorkersInFlight: Number(event.inFlight || 0),
              crewInFlightIds: Array.isArray(event.inFlightIds)
                ? event.inFlightIds
                : stateRef.current.runtimeState?.crewInFlightIds || [],
              crewWorkers: Array.isArray(event.workers)
                ? event.workers
                : stateRef.current.runtimeState?.crewWorkers || [],
            },
          });
          break;
        }

        case "crew:changed": {
          const rs = event;
          const crewActive = Boolean(rs.crewActive);
          update({
            runtimeState: {
              ...stateRef.current.runtimeState,
              ...rs,
              crewActive,
              crewBase: rs.crewBase || "",
            },
          });
          break;
        }

        case "approval-mode:changed": {
          const rs = event;
          update({
            runtimeState: {
              ...stateRef.current.runtimeState,
              approvalMode: rs.approvalMode,
              ...rs,
            },
          });
          break;
        }

        case "sandbox-mode:changed": {
          const rs = event;
          update({
            runtimeState: {
              ...stateRef.current.runtimeState,
              sandboxMode: rs.sandboxMode,
              ...(rs.shell ? { shell: rs.shell } : {}),
              ...(rs.sandboxAvailability ? { sandboxAvailability: rs.sandboxAvailability } : {}),
              ...(rs.approvalUiEnabled !== undefined
                ? { approvalUiEnabled: rs.approvalUiEnabled }
                : {}),
            },
          });
          break;
        }

        case "runtime:state": {
          const rs = event.state || {};
          const runtimeState = { ...stateRef.current.runtimeState, ...rs };
          if (rs.reasoningEffort == null) {
            runtimeState.reasoningEffort =
              stateRef.current.runtimeState?.reasoningEffort;
          }
          if (rs.reasoningEnabled == null) {
            runtimeState.reasoningEnabled =
              stateRef.current.runtimeState?.reasoningEnabled;
          }
          if (rs.reasoningAuto == null) {
            runtimeState.reasoningAuto =
              stateRef.current.runtimeState?.reasoningAuto;
          }
          update({
            runtimeState,
            pendingSpecApproval: rs?.pendingSpecApproval || null,
            pendingReflectApproval: rs?.pendingReflectSkill || null,
            userInputRequest: rs?.pendingUserInput || null,
            busy: !!rs.busy,
            live: !!rs.busy,
            stage: rs.busy ? stateRef.current.stage : "idle",
            stageLabel: rs.busy ? stateRef.current.stageLabel : "",
          });
          break;
        }

        case "session:title_status": {
          if (event.sessionId) {
            setState((prev) => ({
              ...prev,
              sessions: prev.sessions.map((session) =>
                session.id === event.sessionId
                  ? { ...session, titleGenerating: Boolean(event.generating) }
                  : session,
              ),
            }));
          }
          break;
        }

        case "session:title": {
          if (event.sessionId && event.title) {
            setState((prev) => {
              const rs = prev.runtimeState || {};
              const existing = prev.sessions.find((session) => session.id === event.sessionId);
              const eventIsCurrentSession = rs.sessionId === event.sessionId;
              const isGeneral =
                typeof existing?.isGeneral === "boolean"
                  ? existing.isGeneral
                  : eventIsCurrentSession
                    ? Boolean(rs.isGeneral)
                    : undefined;
              const projectDir = isGeneral
                ? null
                : existing?.projectDir ||
                  (eventIsCurrentSession ? rs.cwd || rs.projectDir : null) ||
                  null;
              const projectKey = projectDir
                ? existing?.projectKey || normalizeProjectDirKey(projectDir) || projectDir
                : null;
              const entry = {
                id: event.sessionId,
                title: event.title,
                titleGenerating: false,
                ...(!event.preserveUpdatedAt
                  ? { updatedAt: new Date().toISOString() }
                  : {}),
                messageCount: Math.max(
                  1,
                  Number(existing?.messageCount || 0),
                ),
                ...(typeof isGeneral === "boolean" ? { isGeneral } : {}),
                ...(projectDir ? { projectDir, projectKey } : {}),
              };
              return {
                ...prev,
                sessions: event.preserveUpdatedAt
                  ? patchSidebarSession(prev.sessions, entry)
                  : upsertSidebarSession(prev.sessions, entry),
              };
            });
          }
          break;
        }
      }
    },
    [
      addMessage,
      update,
      upsertRuntimeActivity,
      clearRuntimeActivityLater,
      loadGitInfo,
      loadHistory,
      loadSessions,
      loadMoreSessions,
      loadState,
      loadSessionMessages,
    ],
  );

  const connectSSE = useCallback(() => {
    if (sseRef.current) sseRef.current.close();
    sseBatcherRef.current?.dispose();
    const batcher = createStreamEventBatcher({
      handleEvent,
      waitForReasoningPaint(sessionId, release) {
        if (sessionId !== stateRef.current.currentSessionId || document.hidden) {
          release();
          return undefined;
        }
        const paint = { scheduled: false, frame: 0, release: null };
        const releaseWhenHidden = () => {
          if (document.hidden) paint.release();
        };
        const cancel = () => {
          if (reasoningPaintRef.current === paint) reasoningPaintRef.current = null;
          cancelAnimationFrame(paint.frame);
          document.removeEventListener("visibilitychange", releaseWhenHidden);
        };
        paint.release = () => {
          cancel();
          release();
        };
        reasoningPaintRef.current = paint;
        document.addEventListener("visibilitychange", releaseWhenHidden);
        // Request a commit even if the last reasoning delta was already applied.
        rawSetState((previous) => ({ ...previous }));
        return cancel;
      },
    });
    sseBatcherRef.current = batcher;
    const es = new EventSource("/api/events");
    es.onmessage = (e) => {
      try {
        batcher.push(JSON.parse(e.data));
      } catch (err) {
        console.error("SSE:", err);
      }
    };
    es.onerror = () => {
      es.close();
      batcher.flush();
      update({ runtimeConnected: false });
      clearTimeout(reconnectRef.current);
      reconnectRef.current = setTimeout(() => {
        loadRuntimeSessions()
          .then(() => connectSSE())
          .catch(() => {});
      }, 3000);
    };
    sseRef.current = es;
  }, [handleEvent, loadRuntimeSessions, update]);

  useEffect(() => {
    let alive = true;
    (async () => {
      const isAlive = () => alive;
      const route = parseRoute();
      const configStatusPromise = loadConfigStatus({
        openIfRequired: true,
        isAlive,
      });
      const runtimeSessionsPromise = loadRuntimeSessions({ isAlive });
      const routedStatePromise =
        route.view === "chat" && route.sessionId
          ? loadState(route.sessionId, { isAlive })
          : null;
      if (!alive) return;
      update({
        currentView: route.view,
        targetMessageId: route.view === "chat" ? route.targetMessageId || null : null,
        scrapbookEntryId:
          route.view === "scrapbook"
            ? route.scrapbookEntryId || null
            : stateRef.current.scrapbookEntryId,
        researchSessionId:
          route.view === "research"
            ? route.researchSessionId || null
            : stateRef.current.researchSessionId,
      });

      const [, runtimeSessions] = await Promise.all([
        configStatusPromise,
        runtimeSessionsPromise,
      ]);
      if (!alive) return;
      void api.fetchMcpServers()
        .then((result) => {
          setMcpToolDisplayLabels(buildMcpToolDisplayLabels(result?.servers || []));
        })
        .catch(() => {
          setMcpToolDisplayLabels(buildMcpToolDisplayLabels([]));
        });
      let preferredSessionId = route.sessionId || stateRef.current.currentSessionId;
      if (!preferredSessionId) {
        preferredSessionId = Object.keys(runtimeSessions || {})[0] || null;
      }
      let rs = preferredSessionId
        ? routedStatePromise && preferredSessionId === route.sessionId
          ? await routedStatePromise
          : await loadState(preferredSessionId, { isAlive })
        : null;
      if (!alive) return;
      if (!rs) {
        const snapshot = await api.fetchSessionSidebar().catch(() => ({ sessions: [], pages: {} }));
        const sessions = snapshot.sessions;
        if (!alive) return;
        preferredSessionId =
          Object.keys(runtimeSessions || {}).find((id) => id !== preferredSessionId) ||
          sessions?.[0]?.id ||
          null;
        update({ sessions, sessionPages: snapshot.pages, currentSessionId: preferredSessionId });
        rs = preferredSessionId
          ? await loadState(preferredSessionId, { isAlive })
          : null;
      }
      if (!alive) return;
      const startupEventsTask = (async () => {
        try {
          const startupEvents = rs?.sessionId
            ? await api.fetchStartupEvents(rs.sessionId)
            : [];
          if (!alive) return;
          for (const ev of startupEvents) {
            if (!ev || isProjectIndexEvent(ev)) continue;
            if (ev.type === "system_tool" || ev.type === "tool") {
              const summary = ev.summary || "";
              if (summary || ev.name) {
                addMessage({
                  role: "system",
                  text: summary ? `${ev.name}: ${summary}` : ev.name,
                  timestamp: new Date().toISOString(),
                  startupTodos: ev.arguments?.tasks,
                });
              }
            }
          }
        } catch {}
      })();
      if (route.view === "chat" && rs?.sessionId) {
        updateRoute("chat", rs.sessionId, {
          replace: true,
          messageId: route.targetMessageId || "",
        });
      }
      await finishInitialization({
        tasks: [
        startupEventsTask,
        loadSessionMessages(null, { isAlive, sessionId: rs?.sessionId }),
        loadHistory({ isAlive, sessionId: rs?.sessionId }),
        loadSessions({ isAlive }),
        loadSkills({ isAlive }),
        loadGitInfo({ isAlive, sessionId: rs?.sessionId }),
        api
          .fetchVersion()
          .then((versionInfo) => {
            if (isAlive()) update({ versionInfo });
          })
          .catch(() => {}),
        ],
        isAlive,
        update,
        connect: connectSSE,
      });
    })();

    const handlePopState = async () => {
      const route = parseRoute();
      update({
        currentView: route.view,
        targetMessageId: route.view === "chat" ? route.targetMessageId || null : null,
        scrapbookEntryId:
          route.view === "scrapbook"
            ? route.scrapbookEntryId || null
            : stateRef.current.scrapbookEntryId,
        researchSessionId:
          route.view === "research"
            ? route.researchSessionId || null
            : stateRef.current.researchSessionId,
      });
      if (route.sessionId) {
        try {
          if (stateRef.current.currentSessionId !== route.sessionId) {
            update({ messagesLoading: true });
            activateSessionView(route.sessionId);
            await Promise.all([
              loadState(route.sessionId),
              loadSessionMessages(null, { sessionId: route.sessionId }),
            ]);
            loadSessions();
            loadGitInfo({ sessionId: route.sessionId });
          } else {
            update({ targetMessageId: route.targetMessageId || null });
          }
        } catch {
          update({ messagesLoading: false });
        }
      }
    };
    window.addEventListener("popstate", handlePopState);

    return () => {
      alive = false;
      if (sseRef.current) sseRef.current.close();
      sseBatcherRef.current?.dispose({ flush: false });
      clearTimeout(reconnectRef.current);
      for (const timer of activityTimersRef.current.values())
        clearTimeout(timer);
      activityTimersRef.current.clear();
      for (const waiter of operationWaitersRef.current.values())
        waiter.reject(new Error("Chat connection closed"));
      operationWaitersRef.current.clear();
      earlyOperationResultsRef.current.clear();
      window.removeEventListener("popstate", handlePopState);
    };
  }, [
    activateSessionView,
    addMessage,
    connectSSE,
    loadConfigStatus,
    loadGitInfo,
    loadHistory,
    loadSessionMessages,
    loadSessions,
    loadRuntimeSessions,
    loadSkills,
    loadState,
    update,
  ]);

  const applyTheme = useCallback((mode) => {
    applyAppearance({ ...readAppearance(), mode });
  }, []);

  const actions = useMemo(() => {
    const snapshotPendingQueues = () => {
      const out = {};
      for (const [sid, queue] of pendingQueueRef.current) {
        out[sid] = queue.map((item) => String(item.message.text || ""));
      }
      return out;
    };

    const runSubmitPrompt = async (input, options = {}) => {
      const sessionId = options.sessionId || stateRef.current.currentSessionId;
      const message = typeof input === "string"
        ? { text: input, skillNames: [], attachmentIds: [], dismissedAlwaysSkills: [] }
        : input || {};
      const line = String(message.text || "");
      if (
        !line.trim() &&
        !(message.attachmentIds || []).length &&
        !(message.skillNames || []).length &&
        !(message.fileReferences || []).length
      ) return;
        const selectedSkillBadges = [
          ...new Set(
            (Array.isArray(message.skillNames) ? message.skillNames : [])
              .map((name) => String(name || "").trim())
              .filter(Boolean),
          ),
        ].map((name) => ({ name, status: "selected" }));
        if (stateRef.current.currentView !== "chat" && !options.stayInView)
          update({ currentView: "chat" });
        // A new user turn must not stream into the prior plan/subagent card.
        if (!message.goalState) {
          planParentMsgRef.current = null;
          planRunPendingRef.current = false;
        }
        const userMessageId = `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const messageAnchorId = stateRef.current.messages.at(-1)?.id || "";
        const youMessage = {
          id: userMessageId,
          role: "you",
          text: line,
          ...(message.goalState ? { goalState: { ...message.goalState, status: "starting" } } : {}),
          skillBadges: selectedSkillBadges,
          fileReferences: Array.isArray(message.fileReferences)
            ? message.fileReferences
            : [],
          attachments: Array.isArray(options.attachments)
            ? options.attachments
            : Array.isArray(message.attachments)
              ? message.attachments
              : [],
          timestamp: new Date().toISOString(),
        };
        // Goal validation happens before the server accepts a turn.
        // Leave the current stream/draft alone until the server accepts it.
        let accepted = false;
        if (!message.goalState) setState((prev) => ({
          ...prev,
          busy: true,
          live: true,
          stage: "thinking",
          stageLabel: t("waitingResponse"),
          sessionRuntimeById: {
            ...prev.sessionRuntimeById,
            [sessionId]: {
              ...prev.sessionRuntimeById[sessionId],
              sessionId,
              busy: true,
              status: "running",
            },
          },
        }));
        try {
          const res = await api.submitMessage(sessionId, {
            text: line,
            messageId: userMessageId,
            ...(message.goalState ? { goalState: message.goalState } : {}),
            ...(options.retryMessageId ? { retryMessageId: options.retryMessageId } : {}),
            skillNames: Array.isArray(message.skillNames) ? message.skillNames : [],
            attachmentIds: Array.isArray(message.attachmentIds)
              ? message.attachmentIds
              : [],
            dismissedAlwaysSkills: Array.isArray(message.dismissedAlwaysSkills)
              ? message.dismissedAlwaysSkills
              : [],
            fileReferences: Array.isArray(message.fileReferences)
              ? message.fileReferences
              : [],
            attachments: pickScrapbookAttachments(
              Array.isArray(options.attachments)
                ? options.attachments
                : Array.isArray(message.attachments)
                  ? message.attachments
                  : [],
            ),
            ...(message.modelText ? { modelText: message.modelText } : {}),
          });
          const result = await res.json().catch(() => ({}));
          if (result?.code === "CONFIG_REQUIRED") {
            update({
              configOpen: true,
              configStatus:
                result.configStatus || stateRef.current.configStatus,
            });
            throw new Error(t("configRequired"));
          }
          if (isSessionTurnBusyResult(result)) {
            if (!message.goalState) update({ busy: false, live: false, stage: "idle", stageLabel: "" });
            return { type: "busy", sessionBusy: true };
          }
          if (!res.ok || result?.error || result?.accepted === false) {
            throw new Error(result.code === "GOAL_ALREADY_SET"
              ? t("goalAlreadySet")
              : result.message || t("actionFailed"));
          }
          accepted = true;
          if (options.retryMessageId) {
            const removed = new Set(options.retryRemovedIds || []);
            setState((prev) => ({ ...prev, messages: prev.messages.filter((m) => !removed.has(m.id)) }));
          } else {
            addMessage(youMessage, { anchorId: messageAnchorId });
          }
          options.onAccepted?.();
          // Sidebar bubbles appear when the conversation starts, not when the
          // empty draft is created/reused.
          setState((prev) => {
            if (options.retryMessageId) return prev;
            const existing = prev.sessions.find((s) => s.id === sessionId);
            if (existing && Number(existing.messageCount || 0) > 0) {
              return {
                ...prev,
                sessions: upsertSidebarSession(prev.sessions, {
                  id: sessionId,
                  updatedAt: new Date().toISOString(),
                  messageCount: Number(existing.messageCount || 0) + 1,
                }),
              };
            }
            const rs = prev.runtimeState || {};
            const isGeneral = Boolean(rs.isGeneral);
            const projectDir = isGeneral ? null : rs.cwd || rs.projectDir || null;
            const entry = buildConversationStartSidebarEntry({
              sessionId,
              text: line,
              isGeneral,
              projectDir,
              projectKey: projectDir
                ? normalizeProjectDirKey(projectDir) || projectDir
                : null,
            });
            if (!entry) return prev;
            return {
              ...prev,
              sessions: upsertSidebarSession(prev.sessions, entry),
            };
          });
          const waitingId = addMessage({
            role: "system",
            text: t("waitingResponse"),
            timestamp: new Date().toISOString(),
            transientKey: "waiting-response",
          });
          try {
            return await waitForAcceptedOperation(result, {
              sessionId,
              waiters: operationWaitersRef.current,
              earlyResults: earlyOperationResultsRef.current,
              fallbackError: t("actionFailed"),
            });
          } catch (err) {
            setState((prev) => ({
              ...prev,
              messages: prev.messages.filter((m) => m.id !== waitingId),
            }));
            throw err;
          }
        } catch (err) {
          // The Goal dialog shows this error and retains the draft. There
          // was no user turn, so do not create a retryable transcript entry.
          if (message.goalState && !accepted) throw err;
          if (
            !isAbortRelatedText(err.message) &&
            err?.name !== "AbortError" &&
            !err.reportedByRuntime
          ) {
            const errorMessage = {
              role: "error",
              text: `Failed: ${err.message}`,
              timestamp: new Date().toISOString(),
              responseStatus: "error",
              retryPrompt: line,
              retryable: Boolean(line.trim()),
            };
            if (options.retryMessageId) {
              setState((prev) => ({
                ...prev,
                messages: prev.messages.map((message) => message.id === options.retryMessageId
                  ? { ...message, ...errorMessage, segments: [{ type: "text", text: errorMessage.text, isStreaming: false }] }
                  : message),
              }));
            } else {
              addMessage(errorMessage);
            }
          }
          update({ busy: false, live: false });
          throw err;
        }
    };

    const submitRef = { current: null };
    const drainQueue = (sessionId) => {
      const queueRef_ = pendingQueueRef.current;
      const queue = (queueRef_.get(sessionId) || []).slice();
      const next = queue.shift();
      if (!next) {
        queueRef_.delete(sessionId);
        update({ pendingQueues: snapshotPendingQueues() });
        return;
      }
      queueRef_.set(sessionId, queue);
      update({ pendingQueues: snapshotPendingQueues() });
      void submitRef.current?.(next.message, {
        ...next.options,
        sessionId,
        __queued: true,
      }).catch(() => {});
    };
    drainQueueRef.current = drainQueue;

    const submit = async (input, options = {}) => {
        const sessionId = options.sessionId || stateRef.current.currentSessionId;
        const message = typeof input === "string"
          ? { text: input, skillNames: [], attachmentIds: [], dismissedAlwaysSkills: [] }
          : input || {};
        const line = String(message.text || "");
        if (
          !line.trim() &&
          !(message.attachmentIds || []).length &&
          !(message.skillNames || []).length &&
          !(message.fileReferences || []).length
        ) return;
        const queued = options.__queued === true;
        const priority = options.priority === true || message.priority === true;
        const sessionBusy =
          sessionOperationsRef.current.has(sessionId) ||
          isSessionBusyInState(stateRef.current, sessionId);
        const enqueueComposer = (front = false) => {
          if (stateRef.current.currentView !== "chat" && !options.stayInView) {
            update({ currentView: "chat" });
          }
          const queue = pendingQueueRef.current.get(sessionId) || [];
          const queuedItem = {
            message,
            options: { ...options, __queued: true, priority: false },
          };
          if (front || priority) queue.unshift(queuedItem);
          else queue.push(queuedItem);
          pendingQueueRef.current.set(sessionId, queue);
          update({ pendingQueues: snapshotPendingQueues() });
        };
        // While a turn is already running for this session, keep the prompt in
        // the composer queue (Cursor-style) instead of sending it into the
        // transcript. Enter appends; jump aborts the current turn and drains.
        if (sessionBusy) {
          if (options.retryMessageId) return { type: "busy", sessionBusy: true };
          if (message.goalState) return { type: "busy", sessionBusy: true };
          const firstQueued = !pendingQueueRef.current.get(sessionId)?.length;
          enqueueComposer(queued);
          if (firstQueued) void api.controlGoal(sessionId, "yield").catch(() => {});
          return queued ? { type: "busy", sessionBusy: true } : undefined;
        }
        let skipDrain = false;
        try {
          const result = await runSessionOperation(
            sessionOperationsRef.current,
            sessionId,
            () => runSubmitPrompt(input, options),
          );
          if (result?.type === "busy") {
            if (!message.goalState) enqueueComposer(true);
            skipDrain = true;
            return result;
          }
          if (
            isAbortRelatedResult(result) &&
            abortContinueInPlaceRef.current !== true
          ) {
            skipDrain = true;
          }
          return result;
        } catch (err) {
          if (
            (isAbortRelatedText(err?.message) ||
              err?.name === "AbortError") &&
            abortContinueInPlaceRef.current !== true
          ) {
            skipDrain = true;
          }
          throw err;
        } finally {
          // Chat submit resolves on HTTP 202 while the turn is still running.
          // Drain only when this session is actually free; otherwise the next
          // queued prompt would overlap the live turn (or get dropped on busy).
          const stillBusy =
            sessionOperationsRef.current.has(sessionId) ||
            isSessionBusyInState(stateRef.current, sessionId);
          if (!skipDrain && !stillBusy) drainQueue(sessionId);
          abortContinueInPlaceRef.current = false;
        }
    };
    submitRef.current = submit;

    const removeQueuedPrompt = (index, sessionId = stateRef.current.currentSessionId) => {
      const queue = (pendingQueueRef.current.get(sessionId) || []).slice();
      const at = Number(index);
      if (!Number.isInteger(at) || at < 0 || at >= queue.length) return;
      queue.splice(at, 1);
      if (queue.length) pendingQueueRef.current.set(sessionId, queue);
      else pendingQueueRef.current.delete(sessionId);
      update({ pendingQueues: snapshotPendingQueues() });
    };

    const moveQueuedPrompt = (index, delta, sessionId = stateRef.current.currentSessionId) => {
      const queue = (pendingQueueRef.current.get(sessionId) || []).slice();
      const at = Number(index);
      const step = Number(delta);
      const next = at + step;
      if (
        !Number.isInteger(at) ||
        !Number.isInteger(step) ||
        step === 0 ||
        at < 0 ||
        at >= queue.length ||
        next < 0 ||
        next >= queue.length
      ) {
        return;
      }
      const [item] = queue.splice(at, 1);
      queue.splice(next, 0, item);
      pendingQueueRef.current.set(sessionId, queue);
      update({ pendingQueues: snapshotPendingQueues() });
    };

    const jumpQueuedPrompt = async (index, sessionId = stateRef.current.currentSessionId) => {
      if (jumpQueuedPromptInFlightRef.current) return;
      const queue = (pendingQueueRef.current.get(sessionId) || []).slice();
      const at = Number(index);
      if (!Number.isInteger(at) || at < 0 || at >= queue.length) return;
      if (at > 0) {
        const [item] = queue.splice(at, 1);
        queue.unshift(item);
        pendingQueueRef.current.set(sessionId, queue);
        update({ pendingQueues: snapshotPendingQueues() });
      }
      // Chat submit resolves on HTTP 202, before the turn finishes, so the
      // in-flight submit's `finally` will not drain after this abort. Wait for
      // the pause to land, then send the jumped prompt in the same click.
      jumpQueuedPromptInFlightRef.current = true;
      abortContinueInPlaceRef.current = true;
      try {
        const sessionBusy =
          sessionOperationsRef.current.has(sessionId) ||
          isSessionBusyInState(stateRef.current, sessionId);
        if (sessionBusy) {
          await abortFnRef.current?.({ continueInPlace: true });
        }
        drainQueue(sessionId);
      } finally {
        jumpQueuedPromptInFlightRef.current = false;
        abortContinueInPlaceRef.current = false;
      }
    };

    return {
      submit,
      controlGoal: (action, id, options) => api.controlGoal(stateRef.current.currentSessionId, action, id, options),
      retryMessage: async (messageId) => {
        const messages = stateRef.current.messages;
        if (messageId !== latestRetryableMessageId(messages)) return;
        const errorIndex = messages.findIndex((message) => message.id === messageId);
        if (errorIndex < 0) return;
        if (messages.slice(errorIndex + 1).some((message) => message.role === "you")) {
          return { error: true, message: "Only the latest user turn can be retried." };
        }
        const userIndex = messages.findLastIndex((message, index) => index < errorIndex && message.role === "you");
        if (userIndex < 0) return;
        const user = messages[userIndex];
        return submit({
          text: user.text || user.segments?.filter((segment) => segment.type === "text").map((segment) => segment.text).join("") || "",
          skillNames: (user.skillBadges || []).filter((badge) => badge.status === "selected").map((badge) => badge.name),
          attachments: user.attachments || [],
          fileReferences: user.fileReferences || [],
        }, {
          retryMessageId: messageId,
          retryRemovedIds: messages.slice(userIndex + 1).map((message) => message.id),
        });
      },
      loadMoreSessions,
      removeQueuedPrompt,
      moveQueuedPrompt,
      jumpQueuedPrompt,

      runChatAction: async (actionName, payload = {}) => {
        const sessionId = stateRef.current.currentSessionId;
        const isReflect = actionName === CHAT_ACTION_NAMES.REFLECT;
        const isDream = actionName === CHAT_ACTION_NAMES.DREAM;
        const usesResultDialog = isReflect || isDream;
        return runSessionOperation(sessionOperationsRef.current, sessionId, async () => {
        update({
          busy: true,
          live: true,
          stage: "thinking",
          stageLabel: t("waitingResponse"),
          ...(isReflect
            ? {
                reflectDialogOpen: true,
                reflectDialogError: "",
                reflectDialogResult: "",
              }
            : {}),
          ...(isDream
            ? {
                dreamDialogOpen: true,
                dreamDialogStatus: "generating",
                dreamDialogResult: null,
                dreamDialogError: "",
              }
            : {}),
        });
        try {
          const response = await api.submitChatAction(sessionId, actionName, payload);
          if (response?.error) throw new Error(response.message || t("actionFailed"));
          const accepted = response?.result;
          const result = await waitForAcceptedOperation(accepted, {
            sessionId,
            waiters: operationWaitersRef.current,
            earlyResults: earlyOperationResultsRef.current,
            fallbackError: t("actionFailed"),
          });
          if (isReflect && !String(result?.text || "").includes("draft pending")) {
            update({
              reflectDialogOpen: true,
              reflectDialogError: "",
              reflectDialogResult: "empty",
            });
          }
          if (isDream) {
            update({
              dreamDialogOpen: true,
              dreamDialogStatus: "complete",
              dreamDialogResult: result || {},
              dreamDialogError: "",
            });
          }
          return result;
        } catch (err) {
          if (!usesResultDialog) {
            addMessage({
              role: "error",
              text: `Failed: ${err.message}`,
              timestamp: new Date().toISOString(),
            });
          }
          update({
            busy: false,
            live: false,
            stage: "idle",
            stageLabel: "",
            ...(isReflect
              ? {
                  reflectDialogOpen: true,
                  reflectDialogError: err.message,
                  reflectDialogResult: "",
                }
              : {}),
            ...(isDream
              ? {
                  dreamDialogOpen: true,
                  dreamDialogStatus: "error",
                  dreamDialogResult: null,
                  dreamDialogError: err.message,
                }
              : {}),
          });
          throw err;
        }
        });
      },

      abort: async (options = {}) => {
        const continueInPlace =
          options.continueInPlace === true ||
          abortContinueInPlaceRef.current === true;
        const stoppedSessionId = stateRef.current.currentSessionId;
        const stoppedTurn =
          !continueInPlace &&
          (stateRef.current.busy === true ||
            isSessionBusyInState(stateRef.current, stoppedSessionId));
        try {
          await api.abortRequest(stateRef.current.currentSessionId, {
            continueInPlace,
          });
        } catch {}
        sseBatcherRef.current?.flush();
        planRunPendingRef.current = false;
        activeMsgRef.current = null;
        const sessionId = stateRef.current.currentSessionId;
        const previousRuntime = stateRef.current.sessionRuntimeById || {};
        const abortUi = {
          busy: false,
          live: false,
          stage: "idle",
          stageLabel: "",
          activeMsgId: null,
          ...(sessionId
            ? {
                sessionRuntimeById: {
                  ...previousRuntime,
                  [sessionId]: {
                    ...previousRuntime[sessionId],
                    sessionId,
                    status: "aborted",
                    busy: false,
                  },
                },
              }
            : {}),
        };
        stateRef.current = { ...stateRef.current, ...abortUi };
        update(abortUi);
        if (stoppedTurn && stateRef.current.currentSessionId === stoppedSessionId) {
          addMessage({
            role: "divider",
            dividerType: "stopped",
            text: t("stoppedDivider"),
            timestamp: new Date().toISOString(),
          });
        }
        setState((prev) => {
          const abortedSteps = getAbortedPlanStepIndexes(prev.messages);
          return {
            ...prev,
            planSteps: abortedSteps.size
              ? prev.planSteps.map((step, index) =>
                  abortedSteps.has(index) &&
                  !["done", "failed"].includes(String(step.status || ""))
                    ? { ...step, status: "failed" }
                    : step,
                )
              : prev.planSteps,
            messages: prev.messages.map((message) => {
              if (
                message.id === planOverviewMsgRef.current &&
                message.planOverview
              ) {
                if (!abortedSteps.size) return message;
                return {
                  ...message,
                  planOverview: {
                    ...message.planOverview,
                    steps: message.planOverview.steps.map((step, index) =>
                      abortedSteps.has(index) &&
                      !["done", "failed"].includes(String(step.status || ""))
                        ? { ...step, status: "failed" }
                        : step,
                    ),
                  },
                };
              }
              return settleRunningCreatePlanCards(
                settleIncompleteTranscriptMessage(message, { reason: "aborted" }),
                { reason: "aborted" },
              );
            }),
          };
        });
      },

      abortSession: async (sessionId) => {
        if (!sessionId) return;
        await abortSessionIds([sessionId], api.abortRequest);
        sseBatcherRef.current?.flush();
        setState((prev) => ({
          ...prev,
          sessionRuntimeById: {
            ...prev.sessionRuntimeById,
            [sessionId]: {
              ...prev.sessionRuntimeById[sessionId],
              sessionId,
              status: "interrupted",
              busy: false,
              needsAttention: false,
            },
          },
        }));
      },

      abortAllSessions: async () => {
        const sessionIds = activeSessionIds(
          stateRef.current.sessionRuntimeById,
        );
        const result = await abortSessionIds(
          sessionIds,
          api.abortRequest,
          { allowPartial: true },
        );
        sseBatcherRef.current?.flush();
        setState((prev) => {
          const sessionRuntimeById = { ...prev.sessionRuntimeById };
          for (const sessionId of result.succeeded) {
            sessionRuntimeById[sessionId] = {
              ...sessionRuntimeById[sessionId],
              sessionId,
              status: "interrupted",
              busy: false,
              needsAttention: false,
            };
          }
          return { ...prev, sessionRuntimeById };
        });
        if (result.failed.length) {
          throw new AggregateError(
            result.failed.map((failure) => failure.reason),
            t("abortSessionsFailed").replace(
              "{{count}}",
              String(result.failed.length),
            ),
          );
        }
      },

      approve: async (id, actionName, ownerSessionId, payload = {}) => {
        const sessionId = ownerSessionId || stateRef.current.currentSessionId;
        try {
          const result = await api.submitChatAction(
            sessionId,
            actionName,
            { requestId: id, ...payload },
          );
          if (result?.code === "STALE_INTERACTION") {
            setState((prev) => reduceSessionEvent(prev, { type: "approval:resolved", sessionId, id }));
            return true;
          }
          return !result?.error && result?.ok !== false && result?.accepted !== false;
        } catch {
          return false;
        }
      },

      respondToUserInput: async (id, response, ownerSessionId) => {
        const effectiveSessionId = ownerSessionId || stateRef.current.currentSessionId;
        try {
          const result = await api.submitUserInput(
            effectiveSessionId,
            id,
            response,
          );
          if (result?.code === "STALE_INTERACTION") {
            setState((prev) => reduceSessionEvent(prev, { type: "user-input:resolved", sessionId: effectiveSessionId, id }));
            return true;
          }
          return !result?.error && result?.ok !== false && result?.accepted !== false;
        } catch {
          return false;
        }
      },

      approveReflect: async (action, feedback) => {
        const draft = stateRef.current.pendingReflectApproval;
        if (!draft) return;
        const actionName =
          action === CHAT_ACTION_NAMES.REFLECT_APPROVE
            ? CHAT_ACTION_NAMES.REFLECT_APPROVE
            : action === CHAT_ACTION_NAMES.REFLECT_REJECT
              ? CHAT_ACTION_NAMES.REFLECT_REJECT
              : feedback?.trim()
                ? CHAT_ACTION_NAMES.REFLECT_REVISE
                : null;
        if (!actionName) return;
        const terminalAction =
          actionName === CHAT_ACTION_NAMES.REFLECT_APPROVE ||
          actionName === CHAT_ACTION_NAMES.REFLECT_REJECT;
        update({
          busy: true,
          live: true,
          stage: "thinking",
          stageLabel: t("waitingResponse"),
          reflectDialogError: "",
          ...(terminalAction
            ? {
                pendingReflectApproval: null,
                reflectDialogOpen: false,
                reflectDialogResult: "",
              }
            : {}),
        });
        try {
          const sessionId = stateRef.current.currentSessionId;
          const response = await api.submitChatAction(sessionId, actionName, {
            ...(feedback?.trim() ? { feedback: feedback.trim() } : {}),
          });
          if (response?.error)
            throw new Error(response.message || "Request failed");
          await waitForAcceptedOperation(response?.result, {
            sessionId,
            waiters: operationWaitersRef.current,
            earlyResults: earlyOperationResultsRef.current,
            fallbackError: t("actionFailed"),
          });
          update({
            busy: false,
            live: false,
            stage: "idle",
            stageLabel: "",
            ...(terminalAction
              ? {
                  pendingReflectApproval: null,
                  reflectDialogOpen: false,
                  reflectDialogError: "",
                  reflectDialogResult: "",
                }
              : {}),
          });
        } catch (err) {
          update({
            busy: false,
            live: false,
            stage: "idle",
            stageLabel: "",
            pendingReflectApproval: draft,
            reflectDialogOpen: true,
            reflectDialogError: err.message,
            reflectDialogResult: "",
          });
        }
      },

      updatePendingReflect: async (draft) => {
        try {
          const result = await api.updatePendingReflect(
            stateRef.current.currentSessionId,
            draft,
          );
          if (result?.error)
            throw new Error(result.message || "Failed to update reflect draft");
          if (result?.draft) update({ pendingReflectApproval: result.draft });
          return result?.draft || null;
        } catch (err) {
          addMessage({
            role: "error",
            text: `Failed: ${err.message}`,
            timestamp: new Date().toISOString(),
          });
          return null;
        }
      },

      approveSpec: async (action) => {
        const spec = stateRef.current.pendingSpecApproval;
        if (!spec) return;
        if (action === CHAT_ACTION_NAMES.SPEC_EXECUTE || action === CHAT_ACTION_NAMES.SPEC_PLAN_AND_EXECUTE) {
          const display = buildSpecExecuteDisplayMessage(
            spec,
            action === CHAT_ACTION_NAMES.SPEC_PLAN_AND_EXECUTE ? "plan" : "direct",
          );
          addMessage({
            role: "you",
            text: display.text,
            specExecution: display.specExecution,
            timestamp: new Date().toISOString(),
          });
        }
        update({
          busy: true,
          live: true,
          stage: "thinking",
          stageLabel: t("waitingResponse"),
        });
        try {
          if (action === LOCAL_SPEC_REVIEW_ACTIONS.DELETE) {
            const result = await api.deletePendingSpec(
              stateRef.current.currentSessionId,
            );
            if (result?.error)
              throw new Error(result.message || "Failed to delete spec");
            update({ busy: false, live: false, stage: "idle", stageLabel: "" });
            return;
          }
          if (action === CHAT_ACTION_NAMES.SPEC_PLAN_AND_EXECUTE) planRunPendingRef.current = true;
          const result = await api.submitChatAction(
            stateRef.current.currentSessionId,
            action,
          );
          if (result?.error)
            throw new Error(result.message || "Request failed");
        } catch (err) {
          planRunPendingRef.current = false;
          addMessage({
            role: "error",
            text: `Failed: ${err.message}`,
            timestamp: new Date().toISOString(),
          });
          update({ busy: false, live: false, stage: "idle", stageLabel: "" });
        }
      },

      updatePendingSpec: async (spec) => {
        try {
          const result = await api.updatePendingSpec(
            stateRef.current.currentSessionId,
            spec,
          );
          if (result?.error)
            throw new Error(result.message || "Failed to update spec");
          if (result?.spec) update({ pendingSpecApproval: result.spec });
          return result?.spec || null;
        } catch (err) {
          addMessage({
            role: "error",
            text: `Failed: ${err.message}`,
            timestamp: new Date().toISOString(),
          });
          return null;
        }
      },

      openSpecReview: async (spec) => {
        if (!spec?.path) return null;
        try {
          const result = await api.openSpecReview(
            stateRef.current.currentSessionId,
            spec.path,
          );
          if (result?.error)
            throw new Error(result.message || "Failed to open spec");
          if (result?.spec) update({ pendingSpecApproval: result.spec });
          return result?.spec || null;
        } catch (err) {
          addMessage({
            role: "error",
            text: `Failed: ${err.message}`,
            timestamp: new Date().toISOString(),
          });
          return null;
        }
      },

      dismissPlanProgress: () => update({ planSteps: [] }),

      switchSession: async (sessionId, options = {}) => {
        const currentSessionId = stateRef.current.currentSessionId;
        if (!sessionId || sessionId === currentSessionId) return;
        const targetMessageId = String(options.targetMessageId || "").trim();
        update({ currentView: "chat", messagesLoading: true, gitWorkspace: createGitWorkspaceLoading(sessionId || "") });
        try {
          const result = await api.switchSession(sessionId);
          if (result.ok) {
            const cachedTargetMessages =
              stateRef.current.sessionMessagesById?.[sessionId] || [];
            updateRoute("chat", sessionId, { messageId: targetMessageId });
            activateSessionView(sessionId);
            restoreActiveMsgRef(
              cachedTargetMessages,
              result.state?.busy === true ||
                ACTIVE_SESSION_STATUSES.has(
                  stateRef.current.sessionRuntimeById?.[sessionId]?.status,
                ),
            );

            if (result.state)
              setState((prev) => ({
                ...prev,
                targetMessageId,
                runtimeState: result.state,
                sessionRuntimeById: {
                  ...prev.sessionRuntimeById,
                  [sessionId]: {
                    ...prev.sessionRuntimeById[sessionId],
                    ...result.state,
                  },
                },
                projectCwd: projectNameFromRuntimeState(result.state),
                isGeneral: !!result.state.isGeneral,
                busy: !!result.state.busy,
                live: !!result.state.busy,
                stageLabel: result.state.busy ? t("waitingResponse") : "",
              }));
            else {
              await loadState(sessionId);
              const rs = stateRef.current.runtimeState;
              update({
                busy: !!rs?.busy,
                live: !!rs?.busy,
                stageLabel: rs?.busy ? t("waitingResponse") : "",
                targetMessageId,
              });
            }

            const msgPromise = loadSessionMessages(
              result.sessionData,
              { sessionId, reconcileCached: true },
            );
            loadSessions();
            loadGitInfo({ sessionId });
            if (result.state?.runtimePending) {
              void loadState(sessionId, {
                isAlive: () =>
                  stateRef.current.currentSessionId === sessionId,
              });
            }
            await msgPromise;
          } else {
            update({ messagesLoading: false });
          }
        } catch {
          update({ messagesLoading: false });
        }
      },

      deleteSession: async (sessionId) => {
        try {
          const deletingCurrent =
            sessionId === stateRef.current.runtimeState?.sessionId;
          const result = await api.deleteSession(sessionId);
          if (result?.error) return result;
          setState((prev) => ({
            ...prev,
            sessions: prev.sessions.filter(
              (session) => session.id !== sessionId,
            ),
            sessionRuntimeById: Object.fromEntries(
              Object.entries(prev.sessionRuntimeById).filter(
                ([id]) => id !== sessionId,
              ),
            ),
            sessionMessagesById: Object.fromEntries(
              Object.entries(prev.sessionMessagesById).filter(
                ([id]) => id !== sessionId,
              ),
            ),
          }));
          if (deletingCurrent) {
            update({ currentView: "chat", messagesLoading: true });
            const replacement = await api.newSession(
              stateRef.current.runtimeState?.cwd ||
                stateRef.current.runtimeState?.projectDir,
            );
            if (!replacement?.ok || !replacement.sessionId) {
              throw new Error(
                replacement?.message || "Failed to create replacement session",
              );
            }
            updateRoute("chat", replacement.sessionId, { replace: true });
            activateSessionView(replacement.sessionId);
            await Promise.all([
              loadState(replacement.sessionId),
              loadSessionMessages(null, { sessionId: replacement.sessionId }),
              loadGitInfo({ sessionId: replacement.sessionId }),
            ]);
            update({ busy: false, live: false, stage: "idle", stageLabel: "" });
          }
          loadSessions();
          return result;
        } catch (err) {
          return { error: true, message: err.message };
        }
      },

      renameSessionTitle: async (sessionId, title) => {
        try {
          const result = await api.renameSessionTitle(sessionId, title);
          if (result?.error || !result?.title) return result;
          setState((prev) => ({
            ...prev,
            runtimeState:
              prev.runtimeState?.sessionId === sessionId
                ? { ...prev.runtimeState, sessionTitle: result.title }
                : prev.runtimeState,
            sessions: patchSidebarSession(prev.sessions, {
              id: sessionId,
              title: result.title,
            }),
          }));
          return result;
        } catch (err) {
          return { error: true, message: err.message };
        }
      },

      regenerateSessionTitle: async (sessionId) => {
        setState((prev) => ({
          ...prev,
          sessions: prev.sessions.map((session) =>
            session.id === sessionId
              ? { ...session, titleGenerating: true }
              : session,
          ),
        }));
        try {
          const result = await api.regenerateSessionTitle(sessionId);
          if (result?.error || !result?.title) return result;
          setState((prev) => ({
            ...prev,
            sessions: patchSidebarSession(prev.sessions, {
              id: sessionId,
              title: result.title,
            }),
          }));
          return result;
        } catch (err) {
          return { error: true, message: err.message };
        } finally {
          setState((prev) => ({
            ...prev,
            sessions: prev.sessions.map((session) =>
              session.id === sessionId
                ? { ...session, titleGenerating: false }
                : session,
            ),
          }));
        }
      },

      getCurrentSessionTitle: () => {
        const { currentSessionId, runtimeState, sessions } = stateRef.current;
        const sidebarTitle = sessions.find((session) => session.id === currentSessionId)?.title;
        return sidebarTitle || (runtimeState?.sessionId === currentSessionId ? runtimeState.sessionTitle : "") || "";
      },

      forkSession: async (messageId, title) => {
        const sessionId = String(stateRef.current.currentSessionId || "").trim();
        const targetMessageId = String(messageId || "").trim();
        if (!sessionId || !targetMessageId) {
          return { error: true, message: "Missing session" };
        }
        if (
          stateRef.current.busy ||
          stateRef.current.live ||
          isSessionBusyInState(stateRef.current, sessionId)
        ) {
          return { error: true, message: t("forkSessionBusy") };
        }
        try {
          const result = await api.forkSession(sessionId, targetMessageId, title);
          if (!result?.ok || !result.sessionId) {
            const message = result?.code === "BUSY"
              ? t("forkSessionBusy")
              : result?.message || t("forkSessionFailed");
            return { error: true, message };
          }
          if (stateRef.current.currentSessionId === sessionId) {
            await switchSessionRef.current?.(result.sessionId);
          }
          return { ok: true, sessionId: result.sessionId };
        } catch (err) {
          return { error: true, message: err?.message || t("forkSessionFailed") };
        }
      },

      newSession: async () => {
        update({ currentView: "chat", messagesLoading: true });
        try {
          const result = await api.newSession(
            stateRef.current.runtimeState?.cwd ||
              stateRef.current.runtimeState?.projectDir,
          );
          if (result.ok) {
            if (result.sessionId) {
              updateRoute("chat", result.sessionId);
              activateSessionView(result.sessionId);
              await loadState(result.sessionId);
              update({ busy: false, live: false, stage: "idle", stageLabel: "" });
            }
            // Empty drafts stay out of the sidebar until the first message.
            loadSessions({ force: true });
            update({ messagesLoading: false });
          } else {
            update({ messagesLoading: false });
          }
        } catch {
          update({ messagesLoading: false });
        }
      },

      askScrapbookEntry: async (entryId) => {
        update({ currentView: "chat", messagesLoading: true, gitWorkspace: createGitWorkspaceLoading(sessionId || "") });
        try {
          const payloadResult = await api.buildScrapbookAskPayload(entryId);
          if (payloadResult?.error || !payloadResult?.payload) {
            throw new Error(payloadResult?.message || "Could not prepare note context");
          }
          const result = await api.openProject("__codemini_general__", { newSession: true });
          if (!result?.ok || !result?.sessionId) {
            throw new Error(result?.message || "Could not create a new session");
          }
          updateRoute("chat", result.sessionId);
          activateSessionView(result.sessionId);
          if (result.state) {
            setState((prev) => ({
              ...prev,
              runtimeState: result.state,
              sessionRuntimeById: {
                ...prev.sessionRuntimeById,
                [result.sessionId]: {
                  ...prev.sessionRuntimeById[result.sessionId],
                  ...result.state,
                },
              },
              projectCwd: projectNameFromRuntimeState(result.state),
              isGeneral: !!result.state.isGeneral,
              live: !!result.state.busy,
              busy: !!result.state.busy,
              stageLabel: result.state.busy ? t("waitingResponse") : "",
            }));
          } else {
            await loadState(result.sessionId);
            update({ live: false, busy: false, stage: "idle", stageLabel: "" });
          }
          if (result.sessionData) {
            await loadSessionMessages(result.sessionData, { sessionId: result.sessionId });
          }
          await loadSessions({ force: true });
          update({
            messagesLoading: false,
            pendingScrapbookContext: Array.isArray(payloadResult.payload.attachments)
              && payloadResult.payload.attachments[0]
              ? {
                  entryId,
                  attachment: payloadResult.payload.attachments[0],
                  modelText: payloadResult.payload.modelText || "",
                }
              : null,
          });
          return { ok: true, sessionId: result.sessionId };
        } catch (err) {
          update({ messagesLoading: false });
          return { error: true, message: String(err?.message || "Could not ask about note") };
        }
      },

      saveAssistantReplyToScrapbook: async ({ messageId, answerText } = {}) => {
        const sessionId = String(stateRef.current.currentSessionId || "").trim();
        const targetMessageId = String(messageId || "").trim();
        const contentText = String(answerText || "").trim();
        if (!sessionId || !targetMessageId || !contentText) {
          return { error: true, message: "Missing note source message" };
        }
        const messages = Array.isArray(stateRef.current.messages)
          ? stateRef.current.messages
          : [];
        const answerIndex = messages.findIndex((message) => message?.id === targetMessageId);
        const sourceQuestionText =
          answerIndex > 0
            ? [...messages.slice(0, answerIndex)]
                .reverse()
                .find((message) => message?.role === "you")
                ?.text || ""
            : "";
        try {
          return await api.createChatAnswerScrapbookEntry({
            sessionId,
            messageId: targetMessageId,
            questionText: sourceQuestionText,
            answerText: contentText,
          });
        } catch (err) {
          return { error: true, message: String(err?.message || "Failed to save note") };
        }
      },

      openChatMessage: async (sessionId, messageId) => {
        const targetSessionId = String(sessionId || "").trim();
        const targetMessageId = String(messageId || "").trim();
        if (!targetSessionId || !targetMessageId) {
          return { error: true, message: "Missing chat message target" };
        }
        if (stateRef.current.currentSessionId === targetSessionId) {
          update({
            currentView: "chat",
            targetMessageId: targetMessageId,
            scrapbookEntryId: null,
          });
          updateRoute("chat", targetSessionId, { messageId: targetMessageId });
          return { ok: true };
        }
        await api.switchSession(targetSessionId)
          .then(async (result) => {
            if (!result?.ok) {
              throw new Error(result?.message || "Could not open the source chat");
            }
            const cachedTargetMessages =
              stateRef.current.sessionMessagesById?.[targetSessionId] || [];
            update({ currentView: "chat", messagesLoading: true, gitWorkspace: createGitWorkspaceLoading(sessionId || "") });
            updateRoute("chat", targetSessionId, { messageId: targetMessageId });
            activateSessionView(targetSessionId);
            restoreActiveMsgRef(
              cachedTargetMessages,
              result.state?.busy === true ||
                ACTIVE_SESSION_STATUSES.has(
                  stateRef.current.sessionRuntimeById?.[targetSessionId]?.status,
                ),
            );
            if (result.state) {
              setState((prev) => ({
                ...prev,
                targetMessageId,
                runtimeState: result.state,
                sessionRuntimeById: {
                  ...prev.sessionRuntimeById,
                  [targetSessionId]: {
                    ...prev.sessionRuntimeById[targetSessionId],
                    ...result.state,
                  },
                },
                projectCwd: projectNameFromRuntimeState(result.state),
                isGeneral: !!result.state.isGeneral,
                busy: !!result.state.busy,
                live: !!result.state.busy,
                stageLabel: result.state.busy ? t("waitingResponse") : "",
              }));
            } else {
              await loadState(targetSessionId);
              const rs = stateRef.current.runtimeState;
              update({
                busy: !!rs?.busy,
                live: !!rs?.busy,
                stageLabel: rs?.busy ? t("waitingResponse") : "",
                targetMessageId,
              });
            }
            const msgPromise = loadSessionMessages(
              result.sessionData,
              { sessionId: targetSessionId, reconcileCached: true },
            );
            loadSessions();
            loadGitInfo({ sessionId: targetSessionId });
            await msgPromise;
            update({ messagesLoading: false });
          });
        return { ok: true };
      },

      openProject: async (projectPath, options = {}) => {
        const nextView = options.view || "chat";
        const openingGeneral =
          projectPath === "__codemini_general__" ||
          String(projectPath || "").trim() === "";
        update({
          currentView: nextView,
          projectOpen: false,
          messagesLoading: nextView === "chat",
          isGeneral: openingGeneral,
          targetMessageId: null,
          gitWorkspace: createGitWorkspaceLoading(""),
        });
        try {
          const result = await api.openProject(projectPath, {
            newSession: Boolean(options.newSession),
            activateProject: options.activateProject !== false,
          });
          if (result.ok) {
            update({
              currentView: nextView,
              projectOpen: false,
            });
            if (result.sessionId) {
              updateRoute("chat", result.sessionId, { messageId: "" });
              activateSessionView(result.sessionId);
            }
            if (result.state) {
              setState((prev) => ({
                ...prev,
                runtimeState: result.state,
                sessionRuntimeById: {
                  ...prev.sessionRuntimeById,
                  [result.sessionId]: {
                    ...prev.sessionRuntimeById[result.sessionId],
                    ...result.state,
                  },
                },
                projectCwd: projectNameFromRuntimeState(result.state),
                isGeneral: !!result.state.isGeneral,
                busy: !!result.state.busy,
                live: !!result.state.busy,
                stageLabel: result.state.busy ? t("waitingResponse") : "",
              }));
            } else {
              await loadState(result.sessionId);
              const rs = stateRef.current.runtimeState;
              update({
                busy: !!rs?.busy,
                live: !!rs?.busy,
                stageLabel: rs?.busy ? t("waitingResponse") : "",
              });
            }
            const msgPromise =
              nextView === "chat" && result.sessionData
                ? loadSessionMessages(result.sessionData, {
                    sessionId: result.sessionId,
                  })
                : Promise.resolve();
            const backgroundTasks = [
              loadSessions({ force: true }),
              loadGitInfo({ sessionId: result.sessionId }),
            ];
            await msgPromise;
            if (nextView === "chat") update({ messagesLoading: false });
            await Promise.all(backgroundTasks);
          } else if (nextView === "chat") {
            update({ messagesLoading: false });
          }
          return result;
        } catch {
          if (nextView === "chat") update({ messagesLoading: false });
        }
        return undefined;
      },

      switchView: (view, options = {}) => {
        const scrapbookEntryId =
          view === "scrapbook" ? options.scrapbookEntryId || null : null;
        const researchSessionId =
          view === "research" ? options.researchSessionId || null : null;
        update({ currentView: view, scrapbookEntryId, researchSessionId, targetMessageId: null });
        if (view === "sessions") updateRoute(view, null);
        if (view === "activity") updateRoute(view, null);
          if (view === "scheduled-tasks") updateRoute(view, null);
        if (view === "scrapbook") {
          updateRoute(view, null, { scrapbookEntryId });
        }
        if (view === "research") {
          updateRoute(view, null, { researchSessionId });
        }
        if (view === "chat") {
          const rs = stateRef.current.runtimeState;
          updateRoute("chat", rs?.sessionId, { messageId: "" });
        }
      },

      openScrapbookHome: () => {
        update({ currentView: "scrapbook", scrapbookEntryId: null, researchSessionId: null, targetMessageId: null });
        updateRoute("scrapbook", null, { scrapbookEntryId: "" });
      },

      openScrapbookEntry: (entryId) => {
        const scrapbookEntryId = String(entryId || "").trim();
        update({ currentView: "scrapbook", scrapbookEntryId, researchSessionId: null, targetMessageId: null });
        updateRoute("scrapbook", null, { scrapbookEntryId });
      },

      openResearchHome: () => {
        update({ currentView: "research", researchSessionId: null, scrapbookEntryId: null, targetMessageId: null });
        updateRoute("research", null, { researchSessionId: "" });
      },

      openResearchSession: (sessionId) => {
        const researchSessionId = String(sessionId || "").trim();
        update({ currentView: "research", researchSessionId, scrapbookEntryId: null, targetMessageId: null });
        updateRoute("research", null, { researchSessionId });
      },

      toggleTheme: () => {
        const stored = localStorage.getItem("codemini-theme") || "auto";
        const cycle = { light: "dark", dark: "auto", auto: "light" };
        const next = cycle[stored] || "auto";
        applyTheme(next);
      },

      setTheme: applyTheme,

      setConfigOpen: (open) => update({ configOpen: open }),
      refreshConfigStatus: () => loadConfigStatus(),
      refreshRuntimeState: () => loadState(),
      setupWindowsSandbox: () => {
        if (windowsSandboxSetupPromiseRef.current) return windowsSandboxSetupPromiseRef.current;
        update({ windowsSandboxSetup: { status: "pending" } });
        const operation = (async () => {
          let setup;
          try {
            const result = await api.setupWindowsSandbox();
            setup = { status: result.cancelled ? "cancelled" : "ready" };
          } catch (error) {
            setup = { status: "failed", message: error.message };
          }
          const sessionId = stateRef.current.currentSessionId;
          const [, runtime] = await Promise.all([
            loadConfigStatus(),
            sessionId ? api.fetchState(sessionId).catch(() => null) : null,
          ]);
          if (runtime?.sandboxAvailability) {
            const patch = {
              sandboxAvailability: runtime.sandboxAvailability,
              sandboxMode: runtime.sandboxMode,
              approvalUiEnabled: runtime.approvalUiEnabled,
            };
            setState((prev) => ({
              ...prev,
              runtimeState: prev.currentSessionId === sessionId
                ? { ...prev.runtimeState, ...patch }
                : prev.runtimeState,
              sessionRuntimeById: {
                ...prev.sessionRuntimeById,
                [sessionId]: { ...prev.sessionRuntimeById[sessionId], ...patch },
              },
            }));
          }
          update({ windowsSandboxSetup: setup });
        })().finally(() => { windowsSandboxSetupPromiseRef.current = null; });
        windowsSandboxSetupPromiseRef.current = operation;
        return operation;
      },
      patchRuntimeReasoning: (config) => {
        const patch = extractReasoningRuntimePatch(config);
        update({
          runtimeState: {
            ...stateRef.current.runtimeState,
            ...patch,
          },
        });
      },
      setPurposeReasoning: async (sessionId, purpose, effort) => {
        const result = await api.setRuntimeReasoning(sessionId, purpose, effort);
        const reasoningByPurpose = result?.state?.reasoningByPurpose;
        if (result?.ok !== true || !reasoningByPurpose?.[purpose]) {
          throw new Error("Missing reasoning state");
        }
        const patch = { reasoningByPurpose };
        setState((prev) => ({
          ...prev,
          runtimeState: prev.currentSessionId === sessionId
            ? { ...prev.runtimeState, ...patch }
            : prev.runtimeState,
          sessionRuntimeById: {
            ...prev.sessionRuntimeById,
            [sessionId]: { ...prev.sessionRuntimeById[sessionId], ...patch },
          },
        }));
        return result;
      },
      setCrewMode: async (sessionId, active) => {
        const sid = String(sessionId || stateRef.current.currentSessionId || "").trim();
        const result = await api.setCrewMode(sid, active);
        if (result?.error || result?.ok === false) return result;
        const crew = result?.crew;
        const crewActive = Boolean(crew?.active);
        const crewBase = String(crew?.base || "");
        const crewDirtyCount = crewActive
          ? Math.max(0, Number(result?.dirtyCount) || 0)
          : 0;
        setState((prev) => ({
          ...prev,
          runtimeState: {
            ...(prev.runtimeState || {}),
            crewActive,
            crewBase,
            crewDirtyCount,
          },
          sessionRuntimeById: sid
            ? {
                ...prev.sessionRuntimeById,
                [sid]: {
                  ...(prev.sessionRuntimeById[sid] || { sessionId: sid }),
                  crewActive,
                  crewBase,
                  crewDirtyCount,
                },
              }
            : prev.sessionRuntimeById,
        }));
        return result;
      },
      setSandboxMode: async (sessionId, mode) => {
        const sid = String(sessionId || stateRef.current.currentSessionId || "").trim();
        const previousRuntime = stateRef.current.runtimeState || {};
        const previousSessionRuntime = sid
          ? stateRef.current.sessionRuntimeById?.[sid]
          : undefined;
        setState((prev) => ({
          ...prev,
          runtimeState: { ...(prev.runtimeState || {}), sandboxMode: mode },
          sessionRuntimeById: sid
            ? {
                ...prev.sessionRuntimeById,
                [sid]: {
                  ...(prev.sessionRuntimeById[sid] || { sessionId: sid }),
                  sandboxMode: mode,
                },
              }
            : prev.sessionRuntimeById,
        }));
        try {
          const result = await api.setSandboxMode(sessionId, mode);
          if (result?.error || result?.ok === false) {
            throw new Error(result?.message || "Failed to switch sandbox mode");
          }
          return result;
        } catch (error) {
          setState((prev) => rollbackOptimisticSandboxMode(prev, {
            sessionId: sid,
            optimisticMode: mode,
            previousRuntime,
            previousSessionRuntime,
          }));
          throw error;
        }
      },
      setProjectOpen: (open) => update({ projectOpen: open }),
      setSkillsOpen: (open) => update({ skillsOpen: open }),
      setMcpOpen: (open) => update({ mcpOpen: open }),
      setHooksOpen: (open) => update({ hooksOpen: open }),
      setMemoryOpen: (open) => update({ memoryOpen: open }),
      clearPendingScrapbookContext: () => update({ pendingScrapbookContext: null }),
      clearChatMessageTarget: () => update({ targetMessageId: null }),
      prepareChatAction: (actionName) => {
        if (actionName === CHAT_ACTION_NAMES.REFLECT) {
          update({
            reflectDialogOpen: true,
            reflectDialogError: "",
            reflectDialogResult: "",
          });
        }
        if (actionName === CHAT_ACTION_NAMES.DREAM) {
          update({
            dreamDialogOpen: true,
            dreamDialogStatus: "generating",
            dreamDialogResult: null,
            dreamDialogError: "",
          });
        }
      },
      setReflectDialogOpen: (open) => update({ reflectDialogOpen: open }),
      setDreamDialogOpen: (open) => update({ dreamDialogOpen: open }),
      setSoulsOpen: (open) => update({ soulsOpen: open }),
      notifySoulsChanged: () =>
        update({
          soulsRevision: (stateRef.current.soulsRevision || 0) + 1,
        }),
      setAboutOpen: (open) => update({ aboutOpen: open }),
      setGitDiffOpen: (open) => update({ gitDiffOpen: open }),

      refreshGit(sessionId, action) {
        if (stateRef.current.currentSessionId === sessionId) void loadGitInfo({ sessionId, silent: true });
        if (!action || action === "create" || action === "switch" || action === "commit" || action === "pull") {
          void loadGitBatch(stateRef.current.sessions, { extraDirs: [stateRef.current.runtimeState?.cwd] });
        }
      },

      checkVersion: async () => {
        try {
          const info = await api.fetchVersion();
          update({ versionInfo: info });
        } catch {}
      },

      runUpdate: async () => {
        update({ updateStatus: "updating" });
        try {
          const result = await api.runUpdate();
          if (result.ok) {
            update({ updateStatus: "done" });
          } else {
            update({ updateStatus: "error" });
          }
        } catch {
          update({ updateStatus: "error" });
        }
      },
    };
  }, [
      activateSessionView,
      addMessage,
      applyTheme,
      loadConfigStatus,
      loadGitBatch,
      loadGitInfo,
      loadHistory,
      loadSessionMessages,
      loadSessions,
      loadMoreSessions,
      loadState,
      setState,
      update,
      upsertRuntimeActivity,
    ],
  );

  switchSessionRef.current = actions.switchSession;
  abortFnRef.current = actions.abort;

  const projectedSessions = useMemo(
    () => projectSessionRuntime(state.sessions, state.sessionRuntimeById),
    [state.sessions, state.sessionRuntimeById],
  );
  const projectedState = useMemo(
    () =>
      projectVisibleSessionState({
        ...state,
        sessions: projectedSessions,
      }),
    [state, projectedSessions],
  );

  const value = useMemo(
    () => ({ state: projectedState, actions }),
    [projectedState, actions],
  );
  return (
    <AppContext.Provider value={value}>
      <AppActionsContext.Provider value={actions}>
        <RuntimeModeContext.Provider
          value={projectedState.runtimeState?.mode || "normal"}
        >
          <CrewActiveContext.Provider value={Boolean(projectedState.runtimeState?.crewActive)}>
            <CurrentSessionIdContext.Provider value={projectedState.currentSessionId}>
              {children}
            </CurrentSessionIdContext.Provider>
          </CrewActiveContext.Provider>
        </RuntimeModeContext.Provider>
      </AppActionsContext.Provider>
    </AppContext.Provider>
  );
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error("useApp must be used within AppProvider");
  return ctx;
}

export function useAppActions() {
  const actions = useContext(AppActionsContext);
  if (!actions) throw new Error("useAppActions must be used within AppProvider");
  return actions;
}

export function useRuntimeMode() {
  return useContext(RuntimeModeContext);
}

export function useCrewActive() {
  return useContext(CrewActiveContext);
}

export function useCurrentSessionId() {
  return useContext(CurrentSessionIdContext);
}

import {
  updateToolInSegments,
  upsertSingletonToolCardInSegments,
  upsertToolCardInSegments,
} from "./tool-segments.js";
import { buildHookSegmentEvent } from "./hook-ui.js";
import { formatToolLabel as coreFormatToolLabel } from "../../src/core/tool-display.js";
import { buildReconciledTodoCard, isTodoToolName } from "../../src/core/todo-state.js";
import { mergeTiming, sanitizeTiming } from "../../src/core/usage-timing.js";
import { hasRecordedFileChanges } from "../../src/core/retry-turn.js";

const USAGE_KEYS = [
  "inputTokens",
  "outputTokens",
  "totalTokens",
  "cachedInputTokens",
  "cacheMissInputTokens",
  "cacheWriteInputTokens",
  "reasoningOutputTokens",
  "requests",
];

export function normalizeUsage(usage) {
  if (!usage || typeof usage !== "object") return null;
  const out = {};
  for (const key of USAGE_KEYS) {
    const value = Number(usage?.[key]);
    if (Number.isFinite(value)) out[key] = Math.max(0, Math.round(value));
  }
  if (["reported", "unreported", "partial"].includes(usage.cacheUsageStatus)) {
    out.cacheUsageStatus = usage.cacheUsageStatus;
  }
  const timing = sanitizeTiming(usage.timing);
  if (timing) out.timing = timing;
  return Object.keys(out).length ? out : null;
}

export function routingGraphFromEvent(event = {}) {
  return {
    graphVersion: String(event.graphVersion || ''),
    path: Array.isArray(event.path) ? event.path : [],
    source: String(event.source || ''),
    delegationMode: String(event.delegationMode || ''),
    decisions: event.decisions && typeof event.decisions === 'object'
      ? event.decisions
      : {},
    startedAt: event.startedAt || new Date().toISOString(),
  };
}

export function memoryInjectFromEvent(event = {}, current = null) {
  const startedAt = event.startedAt || new Date().toISOString();
  const retrieved = Array.isArray(event.retrieved)
    ? event.retrieved
    : Array.isArray(event.hits)
      ? event.hits
      : [];
  if (event.mode === 'failure') {
    const base = current && typeof current === 'object' ? { ...current } : {
      query: '',
      mode: 'turn',
      profile: [],
      guaranteed: [],
      retrieved: [],
    };
    return {
      ...base,
      startedAt: base.startedAt || startedAt,
      recovery: [
        ...(Array.isArray(base.recovery) ? base.recovery : []),
        {
          tool: String(event.tool || event.toolName || ''),
          query: String(event.query || ''),
          hits: retrieved,
        },
      ],
    };
  }
  return {
    query: String(event.query || ''),
    mode: 'turn',
    profile: Array.isArray(event.profile) ? event.profile : [],
    guaranteed: Array.isArray(event.guaranteed) ? event.guaranteed : [],
    retrieved,
    startedAt,
    ...(Array.isArray(current?.recovery) ? { recovery: current.recovery } : {}),
  };
}

export function mergeUsage(current, incoming) {
  const a = normalizeUsage(current);
  const b = normalizeUsage(incoming);
  if (!a) return b;
  if (!b) return a;
  const out = {};
  for (const key of USAGE_KEYS) {
    out[key] = Math.max(
      0,
      Math.round(Number(a[key] || 0) + Number(b[key] || 0)),
    );
  }
  if (a.cacheUsageStatus || b.cacheUsageStatus) {
    out.cacheUsageStatus = a.cacheUsageStatus === b.cacheUsageStatus
      ? a.cacheUsageStatus
      : "partial";
  }
  const timing = mergeTiming(a.timing, b.timing);
  if (timing) out.timing = timing;
  return out;
}

export function createSkillSegment(event, status = "running") {
  const now = new Date().toISOString();
  const segment = {
    type: "skill",
    name: event.name,
    status,
    startedAt: event.startedAt || now,
    ...(status === "done" || status === "error"
      ? { endedAt: event.endedAt || now }
      : {}),
    ...(status === "error" && event.summary ? { summary: event.summary } : {}),
  };
  if (event.kind) segment.kind = event.kind;
  if (event.event) segment.event = event.event;
  if (event.source) segment.source = event.source;
  if (event.sourceLabel) segment.sourceLabel = event.sourceLabel;
  if (event.toolName) segment.toolName = event.toolName;
  if (event.matcher) segment.matcher = event.matcher;
  if (event.command) segment.command = event.command;
  if (event.summary && status !== "error") segment.summary = event.summary;
  if (event.reason) segment.reason = event.reason;
  return segment;
}

/** Insert PreToolUse before the tools segment that already shows that tool. */
function findPreToolUseInsertIndex(segments, toolName) {
  const name = String(toolName || "").trim();
  const list = Array.isArray(segments) ? segments : [];
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const segment = list[index];
    if (segment?.type !== "tools" || !Array.isArray(segment.cards)) continue;
    if (!name) return index;
    if (segment.cards.some((card) => String(card?.name || "").trim() === name)) {
      return index;
    }
  }
  return -1;
}

export function addSkillToSegments(segments, event) {
  const source = Array.isArray(segments) ? segments : [];
  const existingIndex = source.findIndex(
    (segment) => segment?.type === "skill" && segment.name === event.name,
  );
  if (existingIndex !== -1) {
    return source.map((segment, index) =>
      index === existingIndex ? createSkillSegment(event) : segment,
    );
  }

  const nextSegment = createSkillSegment(event);
  // Tool cards appear during assistant:tool_call_delta, before PreToolUse runs.
  // Place PreToolUse above the matching tools group so the UI order matches lifecycle.
  if (event?.kind === "hook" && event?.event === "PreToolUse") {
    const insertAt = findPreToolUseInsertIndex(source, event.toolName);
    if (insertAt >= 0) {
      return [
        ...source.slice(0, insertAt),
        nextSegment,
        ...source.slice(insertAt),
      ];
    }
  }
  return [...source, nextSegment];
}

export function updateSkillInSegments(segments, name, updater) {
  const source = Array.isArray(segments) ? segments : [];
  let targetIndex = -1;
  for (let i = source.length - 1; i >= 0; i -= 1) {
    const segment = source[i];
    if (
      segment?.type === "skill" &&
      segment.name === name &&
      segment.status === "running"
    ) {
      targetIndex = i;
      break;
    }
  }
  if (targetIndex === -1) return source;
  return source.map((segment, index) =>
    index === targetIndex ? updater(segment) : segment,
  );
}

export function appendTextSegment(segments, delta, isStreaming = true) {
  const value = String(delta || "");
  if (!value) return Array.isArray(segments) ? segments : [];
  const current = Array.isArray(segments) ? segments : [];
  const now = new Date().toISOString();
  const insertAtPlan = indexBeforeTrailingCreatePlan(current);
  const insertAt =
    insertAtPlan >= 0 ? insertAtPlan : indexBeforeTrailingUserInput(current);
  const before = insertAt >= 0 ? current.slice(0, insertAt) : current;
  const after = insertAt >= 0 ? current.slice(insertAt) : [];
  const last = before[before.length - 1];
  if (last?.type === "text") {
    return [
      ...before.slice(0, -1),
      {
        ...last,
        text: `${last.text || ""}${value}`,
        isStreaming,
        startedAt: last.startedAt || now,
      },
      ...after,
    ];
  }
  return [
    ...before,
    { type: "text", text: value, isStreaming, startedAt: now },
    ...after,
  ];
}

export function replaceLastTextSegment(segments, text, isStreaming = false) {
  const value = String(text || "");
  const current = Array.isArray(segments) ? segments : [];
  // Walk backwards so tool cards after streamed text do not cause a duplicate
  // body when assistant:response finalizes the turn.
  for (let index = current.length - 1; index >= 0; index -= 1) {
    if (current[index]?.type !== "text") continue;
    return current.map((seg, i) =>
      i === index
        ? {
            ...seg,
            text: value,
            isStreaming,
            startedAt: seg.startedAt || new Date().toISOString(),
          }
        : seg,
    );
  }
  return value
    ? [
        ...current,
        {
          type: "text",
          text: value,
          isStreaming,
          startedAt: new Date().toISOString(),
        },
      ]
    : current;
}

function settleResponseText(segments, text) {
  const source = Array.isArray(segments) ? segments : [];
  const boundary = source.findLastIndex((segment) => segment.type === "loop" && segment.phase === "start") + 1;
  const prior = source.slice(0, boundary);
  const step = source.slice(boundary);
  const live = step.filter((segment) => segment.type === "text" && segment.isStreaming);
  if (!live.length) return [...prior, ...replaceLastTextSegment(step, text, false)];

  // A model response may stream text on both sides of a tool or thinking
  // event. The final response is a snapshot of all of that text, not another
  // delta. Keep the original ordering when it matches; otherwise use the
  // snapshot in place of the current step's fragments, leaving cards intact.
  if (live.map((segment) => segment.text || "").join("") === text) {
    return [...prior, ...finishStreamingTextSegments(step)];
  }
  const [first] = live;
  const fragments = new Set(live);
  return [...prior, ...step.flatMap((segment) =>
    segment === first ? [{ ...segment, text, isStreaming: false }] : fragments.has(segment) ? [] : [segment],
  )];
}

export function appendThinkingSegment(segments, delta, isStreaming = true) {
  const value = String(delta || "");
  if (!value) return Array.isArray(segments) ? segments : [];
  const current = Array.isArray(segments) ? segments : [];
  const now = new Date().toISOString();
  const nowMs = Date.parse(now);
  const insertAt = indexBeforeTrailingCreatePlan(current);
  const before = insertAt >= 0 ? current.slice(0, insertAt) : current;
  const after = insertAt >= 0 ? current.slice(insertAt) : [];
  const last = before[before.length - 1];
  if (last?.type === "thinking") {
    const startedAt = last.startedAt || now;
    return [
      ...before.slice(0, -1),
      {
        ...last,
        text: `${last.text || ""}${value}`,
        isStreaming,
        startedAt,
        endedAt: isStreaming ? null : last.endedAt || now,
        durationMs: Math.max(
          Number(last.durationMs || 0),
          nowMs - Date.parse(startedAt),
        ),
      },
      ...after,
    ];
  }
  return [
    ...before,
    {
      type: "thinking",
      text: value,
      isStreaming,
      startedAt: now,
      endedAt: isStreaming ? null : now,
      durationMs: isStreaming ? 0 : null,
    },
    ...after,
  ];
}

function resolveThinkingDurationMs(seg, endedAt) {
  const explicit = Number(seg?.durationMs);
  const startMs = Date.parse(seg?.startedAt || "");
  const endMs = Date.parse(seg?.endedAt || endedAt || "");
  const measured =
    Number.isFinite(startMs) && Number.isFinite(endMs)
      ? Math.max(0, endMs - startMs)
      : null;
  if (Number.isFinite(explicit) && measured != null)
    return Math.max(explicit, measured);
  if (Number.isFinite(explicit)) return Math.max(0, explicit);
  return measured;
}

export function finishThinkingSegments(segments) {
  const endedAt = new Date().toISOString();
  return (Array.isArray(segments) ? segments : []).map((seg) =>
    seg.type === "thinking"
      ? {
          ...seg,
          isStreaming: false,
          endedAt: seg.endedAt || endedAt,
          durationMs: resolveThinkingDurationMs(seg, endedAt),
        }
      : seg,
  );
}

export function finishStreamingTextSegments(segments) {
  return (Array.isArray(segments) ? segments : []).map((seg) =>
    seg.type === "text" ? { ...seg, isStreaming: false } : seg,
  );
}

const TERMINAL_TOOL_STATUSES = new Set([
  "done",
  "failed",
  "error",
  "blocked",
  "aborted",
  "completed",
  "incomplete",
  "cancelled",
  "canceled",
  "skipped",
]);

function isOpenWorkStatus(status) {
  const value = String(status || "").toLowerCase();
  return !value || !TERMINAL_TOOL_STATUSES.has(value);
}

function isPlanLikeToolCard(card) {
  const name = String(card?.name || "").toLowerCase();
  return name === "create_plan" || name === "run_subagent" || name === "fork_task";
}

function settleOpenToolCard(card, { status, summary }) {
  if (!card || typeof card !== "object") return card;
  if (isPlanLikeToolCard(card) || !isOpenWorkStatus(card.status)) return card;
  const endedAt = new Date().toISOString();
  const durationMs = resolveThinkingDurationMs(
    {
      startedAt: card.startedAt,
      endedAt,
      durationMs: Number.isFinite(Number(card.durationMs))
        ? Number(card.durationMs)
        : undefined,
    },
    endedAt,
  );
  return {
    ...card,
    // Do not make an unconfirmed task-list write look successful at turn end.
    status: isTodoToolName(card.name) ? "error" : status,
    summary: card.summary || summary,
    isStreaming: false,
    ...(Number.isFinite(durationMs) ? { durationMs } : {}),
  };
}

function settleOpenWorkInSegments(segments, { status, summary } = {}) {
  const endedAt = new Date().toISOString();
  return (Array.isArray(segments) ? segments : []).map((seg) => {
    if (!seg || typeof seg !== "object") return seg;
    if (seg.type === "thinking") {
      return {
        ...seg,
        isStreaming: false,
        endedAt: seg.endedAt || endedAt,
        durationMs: resolveThinkingDurationMs(seg, endedAt),
      };
    }
    if (seg.type === "text") return { ...seg, isStreaming: false };
    if (seg.type === "skill" || seg.type === "hook") {
      if (!isOpenWorkStatus(seg.status)) return seg;
      return { ...seg, status: status === "done" ? "done" : "error", isStreaming: false };
    }
    if (seg.type === "tools" && Array.isArray(seg.cards)) {
      return {
        ...seg,
        cards: seg.cards.map((card) => settleOpenToolCard(card, { status, summary })),
      };
    }
    if (seg.type === "process" && Array.isArray(seg.groups)) {
      return {
        ...seg,
        groups: settleOpenWorkInSegments(seg.groups, { status, summary }),
      };
    }
    return seg;
  });
}

export function settleIncompleteTranscriptMessage(message, { reason = "aborted" } = {}) {
  if (!message || typeof message !== "object") return message;
  const status = reason === "completed" ? "done" : "error";
  const summary =
    reason === "aborted" ? "Aborted" : reason === "failed" ? "Failed" : "";
  const skillBadges = Array.isArray(message.skillBadges)
    ? message.skillBadges.map((badge) =>
        // Selection/loading badges describe prompt context, not running work.
        !["selected", "always"].includes(badge?.status) && isOpenWorkStatus(badge?.status)
          ? { ...badge, status: status === "done" ? "done" : "error" }
          : badge,
      )
    : message.skillBadges;
  const planStep = message.planStep
    ? {
        ...message.planStep,
        status: TERMINAL_TOOL_STATUSES.has(
          String(message.planStep.status || "").toLowerCase(),
        )
          ? message.planStep.status
          : reason === "completed"
            ? "done"
            : "failed",
      }
    : message.planStep;
  return {
    ...message,
    isComplete: true,
    loading: false,
    ...(reason === "aborted" ? { manualAborted: true } : {}),
    segments: settleOpenWorkInSegments(message.segments, { status, summary }),
    skillBadges,
    planStep,
  };
}

export function latestRetryableMessageId(messages = []) {
  const lastUserIndex = messages.findLastIndex((message) => message?.role === "you");
  if (lastUserIndex < 0 || hasRecordedFileChanges(messages.slice(lastUserIndex + 1))) return "";
  const reply = messages.slice(lastUserIndex + 1).findLast((message) =>
    message && !["you", "system", "divider", "plan-overview"].includes(message.role));
  if (!reply || reply.retryable === false || reply.manualAborted || reply.planStep || reply.transientKey) return "";
  const failed = reply.role === "error" && reply.responseStatus === "error";
  return failed || reply.isComplete === true ? reply.id || "" : "";
}

export function removeEmptyAssistantPlaceholders(messages = [], { turnFinished = false } = {}) {
  const transcript = Array.isArray(messages) ? messages : [];
  // Older failed transcripts may never have marked the placeholder complete.
  // A later error or user turn still proves that placeholder is no longer live.
  const settledBoundary = transcript.findLastIndex((message) => message?.role === "you" || message?.role === "error");
  return transcript.filter((message, index) => {
    if (!message || !["general", "agent", "assistant"].includes(message.role)) return true;
    if (!turnFinished && message.isComplete !== true && index >= settledBoundary) return true;
    if (message.planStep || message.planOverview || message.transientKey) return true;
    if ([message.text, message.content].some((text) => String(text || "").trim())) return true;
    if (["skillBadges", "fileChanges", "attachments", "fileReferences", "startupTodos"]
      .some((key) => Array.isArray(message[key]) && message[key].length)) return true;
    return (message.segments || []).some((segment) => {
      if (!segment) return false;
      if (segment.type === "loop") return false;
      if (segment.type === "text" || segment.type === "thinking") {
        return Boolean(String(segment.text || "").trim());
      }
      if (segment.type === "tools") return Boolean(segment.cards?.length);
      // Preserve skill, plan and other structured activity, including new types.
      return true;
    });
  });
}

export function repairSettledTranscriptMessages(messages = []) {
  return removeEmptyAssistantPlaceholders((Array.isArray(messages) ? messages : []).map((message) => {
    if (!message || typeof message !== "object") return message;
    const settled =
      message.manualAborted === true ||
      message.isComplete === true ||
      message.responseStatus === "aborted";
    if (!settled) return message;
    return settleIncompleteTranscriptMessage(message, {
      reason: message.manualAborted || message.responseStatus === "aborted"
        ? "aborted"
        : "completed",
    });
  }));
}

export function hasThinkingSegment(segments) {
  return (Array.isArray(segments) ? segments : []).some(
    (seg) => seg.type === "thinking" && String(seg.text || "").trim(),
  );
}

export function getReasoningTextFromAssistantMessage(message = {}) {
  if (
    typeof message.reasoning_content === "string" &&
    message.reasoning_content.trim()
  ) {
    return message.reasoning_content.trim();
  }
  if (!Array.isArray(message.reasoning_details)) return "";
  return message.reasoning_details
    .map((block) => {
      if (!block || typeof block !== "object") return "";
      if (block.type === "thinking") return block.thinking || block.text || "";
      if (block.type === "reasoning" || block.type === "reasoning_content") {
        return block.text || block.reasoning_content || "";
      }
      if (block.type === "redacted_thinking") return "[redacted thinking]";
      return "";
    })
    .filter(Boolean)
    .join("\n\n")
    .trim();
}

export function appendUniqueFileChanges(current = [], next = []) {
  const output = Array.isArray(current) ? [...current] : [];
  const seen = new Set(
    output.map((item) => `${item?.path || ""}:${item?.status || ""}`),
  );
  for (const item of Array.isArray(next) ? next : []) {
    const key = `${item?.path || ""}:${item?.status || ""}`;
    if (!item?.path || seen.has(key)) continue;
    seen.add(key);
    output.push(item);
  }
  return output;
}

function defaultStripText(text) {
  return String(text || "");
}

function defaultFormatToolLabel(name) {
  return coreFormatToolLabel(name);
}

function isCreatePlanToolCard(card) {
  const name = String(card?.name || "")
    .toLowerCase()
    .replace(/\(.*$/, "");
  return name === "create_plan" || name === "run_subagent" || name === "fork_task" || Boolean(card?.planRun);
}

/**
 * Keep only early preamble (before plan steps exist) above a trailing create_plan
 * card. Once the plan is executing/settled, later body text must stay below it.
 */
function shouldParkPreambleBeforeCreatePlan(card) {
  if (!isCreatePlanToolCard(card)) return false;
  const status = String(card?.status || "").toLowerCase();
  if (status === "done" || status === "error" || status === "blocked") return false;
  const phase = String(card?.planRun?.phase || "").toLowerCase();
  if (["executing", "completed", "failed", "aborted"].includes(phase)) {
    return false;
  }
  if (Array.isArray(card?.planRun?.steps) && card.planRun.steps.length > 0) {
    return false;
  }
  return true;
}

function isRequestUserInputToolCard(card) {
  const name = String(card?.name || "")
    .toLowerCase()
    .replace(/\(.*$/, "");
  return name === "request_user_input";
}

function shouldParkPreambleBeforeUserInput(card) {
  if (!isRequestUserInputToolCard(card)) return false;
  const status = String(card?.status || "").toLowerCase();
  return status === "running" || status === "blocked";
}

/** Keep preamble text/thinking before a trailing pinned tool card. */
function indexBeforeTrailingPinnedTool(segments = [], matchCard) {
  const current = Array.isArray(segments) ? segments : [];
  for (let index = current.length - 1; index >= 0; index -= 1) {
    const segment = current[index];
    if (
      segment?.type === "text" ||
      segment?.type === "thinking" ||
      segment?.type === "handoff"
    ) {
      continue;
    }
    if (segment?.type !== "tools" || !Array.isArray(segment.cards)) break;
    if (!segment.cards.some(matchCard)) break;
    return index;
  }
  return -1;
}

function indexBeforeTrailingCreatePlan(segments = []) {
  return indexBeforeTrailingPinnedTool(segments, shouldParkPreambleBeforeCreatePlan);
}

function indexBeforeTrailingUserInput(segments = []) {
  return indexBeforeTrailingPinnedTool(segments, shouldParkPreambleBeforeUserInput);
}

function buildToolCardFromEvent(event, options = {}) {
  const formatToolLabel = options.formatToolLabel || defaultFormatToolLabel;
  if (event.type === "assistant:tool_call_delta") {
    const toolCall = event.toolCall || {};
    const toolName = String(toolCall.name || "").trim();
    const toolId =
      String(toolCall.id || "").trim() ||
      `stream-tool-${Number.isFinite(Number(toolCall.index)) ? Number(toolCall.index) : 0}`;
    return {
      id: toolId,
      name: toolName || "tool",
      displayName: toolName
        ? formatToolLabel(toolName)
        : formatToolLabel("tool"),
      arguments: toolCall.arguments || "",
      status: "running",
      startedAt: event.startedAt || new Date().toISOString(),
      durationMs: null,
      summary: "",
      result: "",
    };
  }
  return {
    id: event.id,
    name: event.name,
    displayName: event.displayName || formatToolLabel(event.name),
    arguments: event.arguments,
    status: "running",
    startedAt: event.startedAt || new Date().toISOString(),
    durationMs: null,
    summary: "",
    result: "",
  };
}

function eventFileChanges(event) {
  if (Array.isArray(event.fileChanges) && event.fileChanges.length) {
    return event.fileChanges;
  }
  if (event.fileChange) return [event.fileChange];
  return [];
}

/**
 * Apply a stream/transcript event to a single UI message.
 * Session-level concerns (creating messages, plan overview) stay outside.
 */
export function applyStreamEventToMessage(message, event, options = {}) {
  if (!message || !event?.type) return message;
  const stripText = options.stripText || defaultStripText;
  const finishThinkingBeforeText = options.finishThinkingBeforeText !== false;

  switch (event.type) {
    case "assistant:delta": {
      const delta = stripText(event.text);
      if (!delta) return message;
      const baseSegments = finishThinkingBeforeText
        ? finishThinkingSegments(message.segments)
        : message.segments;
      return {
        ...message,
        segments: appendTextSegment(baseSegments, delta, true),
      };
    }
    case "assistant:reasoning_delta": {
      if (!event.text) return message;
      return {
        ...message,
        segments: appendThinkingSegment(message.segments, event.text, true),
      };
    }
    case "step:start": {
      const step = Math.max(1, Number(event.step) || 1);
      const now = event.startedAt || new Date().toISOString();
      return {
        ...message,
        isComplete: false,
        segments: [
          ...(Array.isArray(message.segments) ? message.segments : []),
          { type: "loop", phase: "start", step, startedAt: now },
        ],
      };
    }
    case "step:end": {
      const step = Math.max(1, Number(event.step) || 1);
      const now = event.endedAt || new Date().toISOString();
      return {
        ...message,
        segments: [
          ...(Array.isArray(message.segments) ? message.segments : []),
          {
            type: "loop",
            phase: "end",
            step,
            reason: event.reason || "",
            durationMs: event.durationMs,
            endedAt: now,
          },
        ],
      };
    }
    case "assistant:response": {
      const reasoningText = getReasoningTextFromAssistantMessage(
        event.assistantMessage,
      );
      let next = message;
      if (reasoningText && !hasThinkingSegment(message.segments)) {
        next = {
          ...next,
          segments: appendThinkingSegment(
            next.segments,
            reasoningText,
            false,
          ),
        };
      }
      const incomingUsage =
        event.usage || event.assistantMessage?.usage || null;
      if (incomingUsage) {
        next = {
          ...next,
          usage: mergeUsage(next.usage, incomingUsage),
        };
      }
      const text = event.text ? stripText(event.text) : "";
      let segments = finishThinkingSegments(next.segments);
      if (text) {
        segments = settleResponseText(segments, text);
      } else {
        segments = finishStreamingTextSegments(segments);
      }
      if (event.interrupted) return settleIncompleteTranscriptMessage({ ...next, segments }, { reason: "failed" });
      return {
        ...next,
        ...(options.markCompleteOnResponse ? { isComplete: true } : {}),
        segments,
      };
    }
    case "assistant:usage": {
      const incomingUsage = normalizeUsage(event.usage);
      if (!incomingUsage) return message;
      return {
        ...message,
        usage: mergeUsage(message.usage, incomingUsage),
      };
    }
    case "tasks:reconciled":
      return applyTaskReconciliationSnapshot(message, event);
    case "assistant:tool_call_delta":
    case "tool:start": {
      const toolCard = buildToolCardFromEvent(event, options);
      if (!toolCard?.id) return message;
      const baseSegments = finishThinkingBeforeText
        ? finishThinkingSegments(message.segments)
        : message.segments;
      return {
        ...message,
        segments: !event.parentToolCallId && ["tasks", "update_todos"].includes(String(toolCard.name || "").toLowerCase())
          ? upsertSingletonToolCardInSegments(baseSegments, toolCard)
          : upsertToolCardInSegments(baseSegments, toolCard),
      };
    }
    case "tool:result": {
      const { segments, updated } = updateToolInSegments(
        message.segments,
        event,
        (card) => ({
          ...card,
          id: event.id || card.id,
          name: event.name || card.name,
          displayName: event.displayName || card.displayName,
          result: event.content || "",
        }),
      );
      return updated ? { ...message, segments } : message;
    }
    case "tool:end":
    case "tool:error":
    case "tool:blocked": {
      const changes = eventFileChanges(event);
      const { segments, updated } = updateToolInSegments(
        message.segments,
        event,
        (card) => {
          if (event.type === "tool:blocked") {
            return {
              ...card,
              id: event.id || card.id,
              name: event.name || card.name,
              displayName: event.displayName || card.displayName,
              status: "blocked",
              summary: event.summary || card.summary || "Tool blocked",
            };
          }
          if (event.type === "tool:error") {
            return {
              ...card,
              id: event.id || card.id,
              name: event.name || card.name,
              displayName: event.displayName || card.displayName,
              status: "error",
              durationMs: event.durationMs,
              summary: event.summary || card.summary,
            };
          }
          return {
            ...card,
            id: event.id || card.id,
            name: event.name || card.name,
            displayName: event.displayName || card.displayName,
            status: "done",
            durationMs: event.durationMs,
            ...(event.summary ? { summary: event.summary } : {}),
            ...(event.resultMeta ? { resultMeta: event.resultMeta } : {}),
            ...(event.fileChange ? { fileChange: event.fileChange } : {}),
            ...(changes.length ? { fileChanges: changes } : {}),
          };
        },
      );
      if (!updated) return message;
      return {
        ...message,
        segments,
        fileChanges: changes.length
          ? appendUniqueFileChanges(message.fileChanges, changes)
          : message.fileChanges,
      };
    }
    case "skill:start": {
      const baseSegments = finishThinkingBeforeText
        ? finishThinkingSegments(message.segments)
        : message.segments;
      return {
        ...message,
        segments: addSkillToSegments(baseSegments, event),
      };
    }
    case "skill:end": {
      const endedAt = event.endedAt || new Date().toISOString();
      return {
        ...message,
        segments: updateSkillInSegments(
          message.segments,
          event.name,
          (segment) => ({
            ...segment,
            status: "done",
            ...(event.summary ? { summary: event.summary } : {}),
            endedAt,
          }),
        ),
      };
    }
    case "skill:error": {
      const endedAt = event.endedAt || new Date().toISOString();
      return {
        ...message,
        segments: updateSkillInSegments(
          message.segments,
          event.name,
          (segment) => ({
            ...segment,
            status: "error",
            ...(event.summary ? { summary: event.summary } : {}),
            endedAt,
          }),
        ),
      };
    }
    case "hook:start": {
      const hookEvent = buildHookSegmentEvent(event);
      const baseSegments = finishThinkingBeforeText
        ? finishThinkingSegments(message.segments)
        : message.segments;
      return {
        ...message,
        segments: addSkillToSegments(baseSegments, {
          ...hookEvent,
          startedAt: event.startedAt || hookEvent.startedAt,
        }),
      };
    }
    case "hook:end":
    case "hook:error": {
      const hookEvent = buildHookSegmentEvent(event);
      const endedAt = event.endedAt || new Date().toISOString();
      const status =
        event.type === "hook:error" ||
        event.decision === "deny" ||
        event.ok === false
          ? "error"
          : "done";
      return {
        ...message,
        segments: updateSkillInSegments(
          message.segments,
          hookEvent.name,
          (segment) => ({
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
              event.error ||
              event.reason ||
              event.summary ||
              event.command ||
              segment.summary,
            reason: event.reason || event.error || segment.reason,
            decision: event.decision || segment.decision,
            additionalContext: event.additionalContext || segment.additionalContext,
            execution: event.execution && typeof event.execution === "object"
              ? event.execution
              : segment.execution,
            endedAt,
          }),
        ),
      };
    }
    default:
      return message;
  }
}

export function applyTaskReconciliationSnapshot(message, snapshot) {
  const card = buildReconciledTodoCard(snapshot);
  return card
    ? { ...message, segments: upsertSingletonToolCardInSegments(message.segments, card) }
    : message;
}

export function isTranscriptStreamEvent(type) {
  const value = String(type || "");
  return (
    value === "assistant:delta" ||
    value === "assistant:reasoning_delta" ||
    value === "assistant:response" ||
    value === "assistant:usage" ||
    value === "assistant:tool_call_delta" ||
    value === "tool:start" ||
    value === "tool:end" ||
    value === "tool:result" ||
    value === "tasks:reconciled" ||
    value === "tool:error" ||
    value === "tool:blocked" ||
    value === "skill:start" ||
    value === "skill:end" ||
    value === "skill:error" ||
    value === "hook:start" ||
    value === "hook:end" ||
    value === "hook:error" ||
    value === "step:start" ||
    value === "step:end"
  );
}

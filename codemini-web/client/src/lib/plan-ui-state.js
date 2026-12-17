import {
  applyStreamEventToMessage,
  appendUniqueFileChanges,
  finishThinkingSegments,
  finishStreamingTextSegments,
  normalizeUsage,
} from "../../../shared/transcript-segments.js";
import { stripPlanProgressText } from "../../../shared/plan-progress-text.js";
import { describeCrewRunSubagent } from "../../../../src/core/tool-display.js";
import { isTodoToolName } from "../../../../src/core/todo-state.js";

const PLAN_NESTED_STREAM_EVENTS = new Set([
  "assistant:delta",
  "assistant:reasoning_delta",
  "assistant:response",
  "assistant:tool_call_delta",
  "tool:start",
  "tool:end",
  "tool:result",
  "tool:error",
  "tool:blocked",
  "tasks:reconciled",
  "step:start",
  "step:end",
]);

export function isCompletedStatus(status) {
  return [
    "done",
    "failed",
    "error",
    "blocked",
    "completed",
    "incomplete",
    "cancelled",
    "canceled",
    "aborted",
  ].includes(String(status || "").toLowerCase());
}

export function isCancelledStatus(status) {
  return ["cancelled", "canceled", "aborted"].includes(
    String(status || "").toLowerCase(),
  );
}

export function isPlanOverviewComplete(message) {
  const steps = message?.planOverview?.steps;
  return (
    message?.role === "plan-overview" &&
    Array.isArray(steps) &&
    steps.length > 0 &&
    steps.every((step) => isCompletedStatus(step.status))
  );
}

export function isCreatePlanCard(card) {
  const name = String(card?.name || "")
    .toLowerCase()
    .replace(/\(.*$/, "");
  return (
    name === "create_plan" ||
    name === "run_subagent" ||
    name === "fork_task" ||
    Boolean(card?.planRun)
  );
}

export function isDelegationCard(card) {
  const name = String(card?.name || "")
    .toLowerCase()
    .replace(/\(.*$/, "");
  return name === "fork_task" || name === "run_subagent";
}

const STOP_REASONS = new Set(["timeout", "max_steps", "incomplete_retries", "checkpoint", "doom_loop"]);
const TERMINAL_PHASES = new Set([
  "completed", "incomplete", "failed", "blocked", "aborted", "cancelled", "canceled",
]);

function readStopReason(value) {
  const reason = String(value || "").trim().toLowerCase();
  return STOP_REASONS.has(reason) ? reason : "";
}

function parseObject(value) {
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { return {}; }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function cardStatusForPhase(phase) {
  if (phase === "failed") return "error";
  if (phase === "incomplete" || phase === "blocked") return phase;
  return TERMINAL_PHASES.has(phase) ? "done" : "running";
}

function planPhaseFromSteps(steps) {
  const statuses = steps.map((step) => String(step.status || "").toLowerCase());
  // A runtime checkpoint stops the pipeline; pending steps have not run.
  if (statuses.includes("incomplete")) return "incomplete";
  if (statuses.length && statuses.every(isCompletedStatus)) {
    if (statuses.some((status) => status === "failed" || status === "error")) return "failed";
    if (statuses.some(isCancelledStatus)) return "cancelled";
    if (statuses.includes("blocked")) return "blocked";
    return "completed";
  }
  return statuses.includes("waiting") ? "waiting" : "executing";
}

export function planCardPresentation(card, { todoTotal = 0, todoCompleted = 0 } = {}) {
  const run = card?.planRun;
  const status = String(card?.status || "").toLowerCase();
  const rawPhase = String(run?.phase || "").toLowerCase();
  const steps = Array.isArray(run?.steps) ? run.steps : [];
  const stopReason = readStopReason(run?.stopReason || card?.stopReason || card?.resultMeta?.stopReason)
    || steps.map((step) => readStopReason(step?.stopReason)).find(Boolean) || "";
  const phase = stopReason || status === "incomplete" ? "incomplete"
    : rawPhase === "canceled" ? "cancelled"
    : rawPhase || ({ done: "completed", running: "executing", error: "failed", blocked: "blocked" }[status] || "planning");
  return {
    phase: phase === "completed" && isDelegationCard(card) && todoCompleted < todoTotal
      ? "returned"
      : phase,
    stopReason,
  };
}

export function planPhaseTitle(phase, { toolName = "" } = {}) {
  const kind = String(toolName || "")
    .toLowerCase()
    .replace(/\(.*$/, "") === "fork_task" ? "Parallel task" : "Subagent";
  switch (String(phase || "").toLowerCase()) {
    case "planning":
      return `${kind} · 准备`;
    case "executing":
      return `${kind} · 运行中`;
    case "waiting":
      return `${kind} · 等待依赖`;
    case "completed":
      return `${kind} · 完成`;
    case "incomplete":
      return `${kind} · 未完成`;
    case "blocked":
      return `${kind} · 依赖阻塞`;
    case "failed":
      return `${kind} · 失败`;
    case "aborted":
      return `${kind} · 已中止`;
    case "cancelled":
    case "canceled":
      return `${kind} · 已取消`;
    default:
      return `${kind} · 任务`;
  }
}

export function stripDelegationTaskPrefix(value) {
  return String(value || "")
    .trim()
    .replace(
      /^(?:(?:子代理|分支|并行任务)(?:\s*[-_]?\s*[a-z0-9一二三四五六七八九十甲乙丙丁]+)?|(?:sub-?agent|branch|parallel task)(?:\s*[-_]?\s*[a-z0-9]+)?)\s*[:：]\s*/i,
      "",
    )
    .trim();
}

export function createEmptyPlanRun({ goal = "", steps = [] } = {}) {
  return {
    phase: steps.length ? "executing" : "planning",
    goal: String(goal || "").trim(),
    steps: (Array.isArray(steps) ? steps : []).map((step, index) => ({
      index: Number(step.index ?? step.step ?? index + 1),
      role: step.role || "general",
      title: step.title || "",
      status: step.status || "pending",
      ...(readStopReason(step.stopReason) ? { stopReason: readStopReason(step.stopReason) } : {}),
      summary: step.summary || "",
      segments: Array.isArray(step.segments) ? step.segments : [],
      model: step.model || "",
      sdkProvider: step.sdkProvider || "",
      taskId: step.taskId || "",
      dependsOn: Array.isArray(step.dependsOn) ? step.dependsOn : [],
      blockedBy: Array.isArray(step.blockedBy) ? step.blockedBy : [],
      ...(step.toolCallId ? { toolCallId: step.toolCallId } : {}),
    })),
  };
}

export function planRunFromTranscript(goal, transcript = []) {
  const blocks = Array.isArray(transcript) ? transcript : [];
  const run = createEmptyPlanRun({
    goal,
    steps: blocks.map((block, index) => ({
      index: block.step || index + 1,
      role: block.role || "general",
      title: block.title || "",
      status: block.status || "done",
      stopReason: block.stopReason,
      summary: block.summary || "",
      segments: Array.isArray(block.segments) ? block.segments : [],
    })),
  });
  return { ...run, phase: planPhaseFromSteps(run.steps) };
}

export function isPlanRunComplete(planRun) {
  const steps = planRun?.steps;
  return (
    Array.isArray(steps) &&
    steps.length > 0 &&
    steps.every((step) => isCompletedStatus(step.status))
  );
}

export function shouldExpandPlanStep(step, { userExpanded } = {}) {
  if (typeof userExpanded === "boolean") return userExpanded;
  const status = String(step?.status || "").toLowerCase();
  if (status === "running") return true;
  if (status === "failed") return true;
  return false;
}

function upsertCreatePlanCard(message, updater, { cardId = "", createIfMissing = true } = {}) {
  const targetId = String(cardId || "").trim();
  let found = false;
  const segments = [];
  for (const segment of Array.isArray(message?.segments) ? message.segments : []) {
    if (segment?.type !== "tools" || !Array.isArray(segment.cards)) {
      segments.push(segment);
      continue;
    }
    const cards = [];
    for (const card of segment.cards) {
      if (!isCreatePlanCard(card)) {
        cards.push(card);
        continue;
      }
      if (targetId) {
        if (String(card.id || "") !== targetId) {
          cards.push(card);
          continue;
        }
        found = true;
        cards.push(updater(card));
        continue;
      }
      // Legacy: no cardId → update the first plan/subagent card only.
      if (found) {
        cards.push(card);
        continue;
      }
      found = true;
      cards.push(updater(card));
    }
    if (cards.length) segments.push({ ...segment, cards });
  }
  if (!found) {
    if (!createIfMissing) return message;
    const card = updater({
      id: targetId || `run_subagent-${Date.now()}`,
      name: "run_subagent",
      status: "running",
      arguments: {},
    });
    return {
      ...message,
      segments: [...segments, { type: "tools", cards: [card] }],
    };
  }
  return { ...message, segments };
}

export function findCreatePlanCard(message, cardId = "") {
  const targetId = String(cardId || "").trim();
  for (const segment of Array.isArray(message?.segments) ? message.segments : []) {
    if (segment?.type !== "tools") continue;
    for (const card of segment.cards || []) {
      if (!isCreatePlanCard(card)) continue;
      if (targetId && String(card.id || "") !== targetId) continue;
      return card;
    }
  }
  return null;
}

export function listCreatePlanCards(message) {
  const cards = [];
  for (const segment of Array.isArray(message?.segments) ? message.segments : []) {
    if (segment?.type !== "tools") continue;
    for (const card of segment.cards || []) {
      if (isCreatePlanCard(card)) cards.push(card);
    }
  }
  return cards;
}

export function messageHasActivePlanRun(message) {
  return listCreatePlanCards(message).some((card) => {
    // Background crew/delegation cards stay "running" after the parent turn
    // ends. They must not swallow later user or wake turns.
    if (isDelegationCard(card)) return false;
    if (String(card.status || "").toLowerCase() === "running") return true;
    const phase = String(card?.planRun?.phase || "").toLowerCase();
    return phase === "planning" || phase === "executing";
  });
}

export function findActivePlanParentMessage(messages = []) {
  return [...(Array.isArray(messages) ? messages : [])]
    .reverse()
    .find((message) => messageHasActivePlanRun(message));
}

function isRestorableTranscriptMessage(message) {
  if (!message || message.transientKey || message.manualAborted) return false;
  return message.role !== "you"
    && message.role !== "divider"
    && message.role !== "system";
}

function messageHasForegroundLiveWork(message) {
  return (message?.segments || []).some((segment) => {
    if (segment?.isStreaming) return true;
    if (segment?.type !== "tools" || !Array.isArray(segment.cards)) return false;
    return segment.cards.some((card) => {
      if (String(card?.status || "").toLowerCase() !== "running") return false;
      return !isDelegationCard(card);
    });
  });
}

function messageHasRunningDelegationCard(message) {
  return (message?.segments || []).some(
    (segment) => segment?.type === "tools"
      && (segment.cards || []).some(
        (card) => String(card?.status || "").toLowerCase() === "running"
          && isDelegationCard(card),
      ),
  );
}

function messageHasOpenPlanStep(message) {
  return Boolean(
    message?.planStep
    && !["done", "failed"].includes(String(message.planStep.status || "")),
  );
}

/**
 * Which bubble later SSE should continue after a history reload.
 * A finished turn must not stay live just because a background
 * run_subagent / fork_task card is still running. An in-progress turn
 * (isComplete === false), a foreground tool, or an open plan step still does.
 */
export function findRestorableActiveMessageId(messages, sessionActive = false) {
  const list = Array.isArray(messages) ? messages : [];
  let passedSettledDelegation = false;
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const message = list[index];
    if (!isRestorableTranscriptMessage(message)) continue;
    if (message.isComplete === false) return message.id;
    if (messageHasForegroundLiveWork(message)) return message.id;
    if (messageHasOpenPlanStep(message)) return message.id;
    const settledDelegation = message.isComplete !== false
      && messageHasRunningDelegationCard(message);
    if (settledDelegation) {
      passedSettledDelegation = true;
      continue;
    }
    if (sessionActive && !passedSettledDelegation) return message.id;
  }
  return null;
}

function planCardHasSpawnArguments(card) {
  const args = card?.arguments && typeof card.arguments === "object" ? card.arguments : {};
  return Boolean(
    String(args.name || "").trim()
    || String(args.prompt || "").trim()
    || String(args.review || "").trim()
    || String(args.resume || "").trim()
    || String(args.role || "").trim()
    || String(args.goal || "").trim()
    || (Array.isArray(args.paths) && args.paths.length)
    || (Array.isArray(args.tasks) && args.tasks.length),
  );
}

function planCardSpawnScore(card) {
  if (!card) return -1;
  const args = card?.arguments && typeof card.arguments === "object" ? card.arguments : {};
  let score = 0;
  if (String(args.name || "").trim()) score += 4;
  if (String(args.prompt || "").trim()) score += 4;
  if (String(args.review || "").trim()) score += 4;
  if (String(args.resume || "").trim()) score += 4;
  if (String(args.role || "").trim()) score += 2;
  if (Array.isArray(args.paths) && args.paths.length) score += 4;
  if (Array.isArray(args.tasks) && args.tasks.length) score += 2;
  const steps = Array.isArray(card.planRun?.steps) ? card.planRun.steps : [];
  if (steps.length) score += 1;
  const first = steps[0];
  if (first?.title || (first?.role && first.role !== "general")) score += 1;
  if (Array.isArray(first?.segments) && first.segments.length) score += 2;
  return score;
}

function mergePlanSteps(primary, extra) {
  if (!extra) return primary;
  if (!primary) return extra;
  const extraSegments = Array.isArray(extra.segments) ? extra.segments : [];
  const primarySegments = Array.isArray(primary.segments) ? primary.segments : [];
  const extraDone = isCompletedStatus(extra.status);
  const primaryDone = isCompletedStatus(primary.status);
  const stopReason = readStopReason(primary.stopReason || extra.stopReason);
  return {
    ...primary,
    role: primary.role && primary.role !== "general" ? primary.role : extra.role || primary.role,
    title: primary.title || extra.title,
    status: stopReason || extra.status === "incomplete" || primary.status === "incomplete"
      ? "incomplete"
      : extraDone && !primaryDone ? extra.status : primary.status,
    ...(stopReason ? { stopReason } : {}),
    summary: primary.summary || extra.summary,
    segments: extraSegments.length > primarySegments.length ? extraSegments : primarySegments,
    toolCallId: primary.toolCallId || extra.toolCallId,
    model: primary.model || extra.model,
    sdkProvider: primary.sdkProvider || extra.sdkProvider,
    taskId: primary.taskId || extra.taskId,
  };
}

function mergePlanCards(owner, leak) {
  if (!owner) return leak;
  if (!leak?.planRun) return owner;
  const ownerSteps = Array.isArray(owner.planRun?.steps) ? owner.planRun.steps : [];
  const leakSteps = Array.isArray(leak.planRun.steps) ? leak.planRun.steps : [];
  const length = Math.max(ownerSteps.length, leakSteps.length);
  const steps = Array.from({ length }, (_, index) => mergePlanSteps(ownerSteps[index], leakSteps[index]));
  const ownerPhase = planCardPresentation(owner);
  const leakPhase = planCardPresentation(leak);
  const stopReason = ownerPhase.stopReason || leakPhase.stopReason;
  const stepPhase = planPhaseFromSteps(steps);
  const phase = stopReason || stepPhase === "incomplete" ||
      ownerPhase.phase === "incomplete" || leakPhase.phase === "incomplete"
    ? "incomplete"
    : TERMINAL_PHASES.has(ownerPhase.phase) ? ownerPhase.phase
      : TERMINAL_PHASES.has(leakPhase.phase) ? leakPhase.phase
        : stepPhase;
  return {
    ...owner,
    status: cardStatusForPhase(phase),
    displayName: planPhaseTitle(phase, { toolName: owner.name }),
    planRun: {
      ...leak.planRun,
      ...owner.planRun,
      phase,
      ...(stopReason ? { stopReason } : {}),
      goal: owner.planRun?.goal || leak.planRun.goal,
      steps,
    },
  };
}

export function removeCreatePlanCard(message, cardId) {
  const targetId = String(cardId || "").trim();
  if (!targetId || !message) return message;
  let changed = false;
  const segments = (Array.isArray(message.segments) ? message.segments : [])
    .map((segment) => {
      if (segment?.type !== "tools" || !Array.isArray(segment.cards)) return segment;
      const cards = segment.cards.filter((card) => {
        if (isCreatePlanCard(card) && String(card.id || "") === targetId) {
          changed = true;
          return false;
        }
        return true;
      });
      if (!changed) return segment;
      return cards.length ? { ...segment, cards } : null;
    })
    .filter(Boolean);
  return changed ? { ...message, segments } : message;
}

/** Prefer the original spawn card (`card.id` with arguments) over a leaked empty duplicate. */
export function findMessageOwningPlanCard(messages, toolCallId = "") {
  const id = String(toolCallId || "").trim();
  if (!id) return null;
  const list = Array.isArray(messages) ? messages : [];
  let best = null;
  let bestScore = -1;
  for (const message of list) {
    const card = findCreatePlanCard(message, id);
    if (!card) continue;
    const score = planCardSpawnScore(card);
    if (score > bestScore) {
      best = message;
      bestScore = score;
    }
  }
  return best;
}

export function reconcileLeakedPlanDispatchCards(messages) {
  const list = Array.isArray(messages) ? messages : [];
  const ids = new Set();
  for (const message of list) {
    for (const card of listCreatePlanCards(message)) {
      if (card?.id) ids.add(String(card.id));
    }
  }
  if (!ids.size) return list;

  let next = list;
  for (const cardId of ids) {
    const owner = findMessageOwningPlanCard(next, cardId);
    if (!owner) continue;
    const ownerCard = findCreatePlanCard(owner, cardId);
    if (!ownerCard) continue;
    let merged = ownerCard;
    for (const message of next) {
      if (message.id === owner.id) continue;
      const duplicate = findCreatePlanCard(message, cardId);
      if (!duplicate) continue;
      merged = mergePlanCards(merged, duplicate);
    }
    next = next.map((message) => {
      if (message.id === owner.id) {
        if (merged === ownerCard) return message;
        return upsertCreatePlanCard(message, () => merged, { cardId, createIfMissing: false });
      }
      const duplicate = findCreatePlanCard(message, cardId);
      if (!duplicate) return message;
      if (planCardHasSpawnArguments(duplicate)) return message;
      return removeCreatePlanCard(message, cardId);
    });
  }
  return next;
}

export function isPlanTranscriptEvent(type) {
  const value = String(type || "");
  return (
    value === "plan:steps" ||
    value === "plan:step_start" ||
    value === "plan:progress" ||
    value === "plan:step_done"
  );
}

/** Legacy create_plan pipeline only. run_subagent is one-step (total=1). */
export function isLegacyFinalPlanStep(event) {
  if (String(event?.type || "") !== "plan:step_done") return false;
  return (
    String(event.role || "").toLowerCase() === "summarizer" ||
    (Number(event.total) > 1 && Number(event.step) === Number(event.total))
  );
}

export function shouldNestStreamEventInPlan(message, event) {
  if (!PLAN_NESTED_STREAM_EVENTS.has(String(event?.type || ""))) return false;
  if (isCreatePlanToolEvent(event)) return false;

  const parentToolCallId = String(event?.parentToolCallId || "").trim();
  if (parentToolCallId) {
    return Boolean(findCreatePlanCard(message, parentToolCallId));
  }

  if (!messageHasActivePlanRun(message)) return false;

  const card = findCreatePlanCard(message);
  const cardName = String(card?.name || "").toLowerCase().replace(/\(.*$/, "");
  if (cardName === "run_subagent" || cardName === "fork_task") return false;

  if (
    event.type === "assistant:delta" ||
    event.type === "assistant:reasoning_delta" ||
    event.type === "assistant:response" ||
    event.type === "step:start" ||
    event.type === "step:end"
  ) {
    return (card?.planRun?.steps || []).some(
      (step) => String(step?.status || "").toLowerCase() === "running",
    );
  }

  return Boolean(card?.planRun?.steps?.length);
}

export function isCreatePlanToolEvent(event) {
  const name = String(event?.name || event?.toolName || event?.toolCall?.name || "")
    .toLowerCase()
    .replace(/\(.*$/, "");
  return name === "create_plan" || name === "run_subagent" || name === "fork_task";
}

/** Apply assistant/tool stream events into the currently running plan step. */
export function applyStreamEventToPlanRun(message, event, options = {}) {
  if (!message || !event?.type) return message;
  if (isCreatePlanToolEvent(event)) {
    const parentCardId = String(event.parentToolCallId || "").trim();
    if (parentCardId && findCreatePlanCard(message, parentCardId)) return message;
    const cardId = String(event.id || event.toolCall?.id || event.toolCallId || "").trim();
    return upsertCreatePlanCard(
      message,
      (card) => {
        const type = String(event.type);
        if (type === "assistant:tool_call_delta" || type === "tool:start") {
          return {
            ...card,
            id: cardId || card.id,
            name: event.name || event.toolCall?.name || card.name || "run_subagent",
            displayName:
              event.displayName ||
              card.displayName ||
              planPhaseTitle("executing", { toolName: event.name || event.toolCall?.name || card.name }) ||
              options.formatToolLabel?.("run_subagent"),
            arguments:
              event.arguments ||
              event.toolCall?.arguments ||
              card.arguments ||
              {},
            status: "running",
            summary: event.summary || card.summary || "",
            planRun: card.planRun || createEmptyPlanRun(),
          };
        }
        if (type === "tool:result" || type === "tool:end" || type === "tool:error" || type === "tool:blocked") {
          const result = event.content || card.result || "";
          const resultPayload = type === "tool:result" ? parseObject(result) : {};
          const current = card.planRun || createEmptyPlanRun();
          const existing = planCardPresentation(card);
          const stopReason = readStopReason(event.stopReason || event.resultMeta?.stopReason)
            || existing.stopReason;
          const incomplete = stopReason || event.resultMeta?.status === "incomplete" || existing.phase === "incomplete";
          const asyncDispatch = isDelegationCard(card) && card.name === "run_subagent"
            && Boolean(describeCrewRunSubagent(parseObject(card.arguments)));
          let phase = existing.phase;
          if (incomplete) phase = "incomplete";
          else if (type === "tool:error" || resultPayload.ok === false) phase = "failed";
          else if (type === "tool:blocked") phase = "blocked";
          else if (type === "tool:end" && !TERMINAL_PHASES.has(phase) && isDelegationCard(card) && !asyncDispatch) {
            phase = "incomplete";
          }
          return {
            ...card,
            status: cardStatusForPhase(phase),
            ...(event.durationMs != null ? { durationMs: event.durationMs } : {}),
            ...(event.summary ? { summary: event.summary } : {}),
            ...(type === "tool:result" ? { result } : {}),
            ...(event.resultMeta ? { resultMeta: { ...card.resultMeta, ...event.resultMeta } } : {}),
            planRun: {
              ...current,
              phase,
              ...(stopReason ? { stopReason } : {}),
              ...(phase === "incomplete" && isDelegationCard(card) ? {
                steps: current.steps.map((step) => isCompletedStatus(step.status) ? step : {
                  ...step,
                  status: "incomplete",
                  ...(stopReason ? { stopReason } : {}),
                }),
              } : {}),
            },
            displayName: planPhaseTitle(phase, { toolName: card.name }),
          };
        }
        return card;
      },
      { cardId },
    );
  }

  const cardId = String(event.parentToolCallId || event.toolCallId || "").trim();
  const hasExplicitPlanParent = Boolean(
    event.parentToolCallId && findCreatePlanCard(message, event.parentToolCallId),
  );
  if (event.parentToolCallId && !hasExplicitPlanParent) return message;
  if (!messageHasActivePlanRun(message) && !hasExplicitPlanParent) return message;

  let nestedFileChanges = [];
  const next = upsertCreatePlanCard(
    message,
    (card) => {
      let planRun = card.planRun;
      if (!planRun?.steps?.length) {
        if (!hasExplicitPlanParent) return card;
        planRun = {
          ...(planRun || createEmptyPlanRun()),
          phase: "executing",
          steps: [
            {
              index: 1,
              role: "general",
              title: "",
              status: "running",
              summary: "",
              segments: [],
              toolCallId: cardId || card.id || "",
            },
          ],
        };
      }
      const steps = planRun.steps.map((step) => ({ ...step }));
      let stepIndex = -1;
      if (cardId) {
        stepIndex = steps.findIndex(
          (step) => String(step.toolCallId || "") === cardId,
        );
      }
      if (stepIndex < 0) {
        stepIndex = steps.findIndex(
          (step) => String(step.status || "").toLowerCase() === "running",
        );
      }
      if (stepIndex < 0) return card;
      const step = steps[stepIndex];
      const pseudo = applyStreamEventToMessage(
        { segments: Array.isArray(step.segments) ? step.segments : [], fileChanges: [] },
        event,
        {
          stripText: stripPlanProgressText,
          ...options,
        },
      );
      nestedFileChanges = Array.isArray(pseudo.fileChanges) ? pseudo.fileChanges : [];
      steps[stepIndex] = {
        ...step,
        segments: Array.isArray(pseudo.segments) ? pseudo.segments : [],
      };
      return {
        ...card,
        planRun: { ...planRun, steps },
      };
    },
    { cardId },
  );
  if (!nestedFileChanges.length) return next;
  return {
    ...next,
    fileChanges: appendUniqueFileChanges(next.fileChanges, nestedFileChanges),
  };
}

export function appendPlanRunStreamingText(message, text) {
  const chunk = stripPlanProgressText(text);
  if (!chunk || !message) return message;
  return applyStreamEventToPlanRun(message, {
    type: "assistant:delta",
    text: chunk,
  });
}

const CREW_SUBAGENT_TAIL_TOOLS = ["submit_crew_review", "crew_complete"];

function orderSubagentToolCards(cards = []) {
  const list = Array.isArray(cards) ? cards : [];
  return [...list].sort((left, right) => {
    const leftName = String(left?.name || "").trim();
    const rightName = String(right?.name || "").trim();
    const leftRank = CREW_SUBAGENT_TAIL_TOOLS.indexOf(leftName);
    const rightRank = CREW_SUBAGENT_TAIL_TOOLS.indexOf(rightName);
    const leftTail = leftRank >= 0;
    const rightTail = rightRank >= 0;
    if (!leftTail && !rightTail) return 0;
    if (leftTail && !rightTail) return 1;
    if (!leftTail && rightTail) return -1;
    return leftRank - rightRank;
  });
}

/** Merge streamed worker tools with the sub-session transcript (e.g. crew_complete). */
export function mergeSubagentStepSegments(streamed = [], authoritative = []) {
  const streamedList = Array.isArray(streamed) ? streamed : [];
  const authList = Array.isArray(authoritative) ? authoritative : [];
  if (!authList.length) return streamedList;

  const authCards = authList.flatMap((segment) =>
    segment?.type === "tools" ? segment.cards || [] : [],
  );
  if (!authCards.length) return streamedList.length ? streamedList : authList;
  const cardsById = new Map(authCards
    .filter((card) => card?.id)
    .map((card) => [String(card.id), card]));
  const hasReconciledTasks = authCards.some((card) => card?.reconciled);
  const seen = new Set();
  const tail = new Map();
  const merged = streamedList.flatMap((segment) => {
    if (segment?.type !== "tools") return [segment];
    const cards = [];
    for (const card of segment.cards || []) {
      const id = String(card?.id || "");
      if ((hasReconciledTasks && isTodoToolName(card?.name)) || seen.has(id)) continue;
      if (id) seen.add(id);
      const authoritativeCard = cardsById.get(id);
      const updated = authoritativeCard ? { ...card, ...authoritativeCard } : card;
      if (id && CREW_SUBAGENT_TAIL_TOOLS.includes(updated.name)) tail.set(id, updated);
      else cards.push(updated);
    }
    return cards.length ? [{ ...segment, cards }] : [];
  });
  const missing = [...cardsById.values()].filter((card) => !seen.has(String(card.id)));
  const rest = orderSubagentToolCards([...missing, ...tail.values()]);
  if (rest.length) {
    const lastTools = merged.findLastIndex((segment) => segment.type === "tools");
    if (lastTools >= 0) {
      merged[lastTools] = { ...merged[lastTools], cards: [...merged[lastTools].cards, ...rest] };
    } else {
      const finalAnswer = merged.findIndex((segment) => segment.type === "handoff" || segment.type === "text");
      merged.splice(finalAnswer < 0 ? merged.length : finalAnswer, 0, { type: "tools", cards: rest });
    }
  }
  return merged;
}

export function applyPlanEventToMessage(message, event) {
  if (!message || !event?.type) return message;
  const type = String(event.type);
  const cardId = String(event.toolCallId || event.parentToolCallId || "").trim();

  if (type === "plan:steps") {
    const planRun = createEmptyPlanRun({
      goal: event.goal || "",
      steps: (event.steps || []).map((step, index) => ({
        index: step.index ?? index + 1,
        role: step.role,
        title: step.title,
        status: step.status || "pending",
        toolCallId: step.toolCallId || cardId || "",
      })),
    });
    planRun.phase = "executing";
    return upsertCreatePlanCard(
      message,
      (card) => ({
        ...card,
        status: "running",
        displayName: planPhaseTitle("executing", { toolName: card.name }),
        planRun: {
          ...planRun,
          goal:
            planRun.goal ||
            String(card.arguments?.goal || card.arguments?.prompt || card.summary || "").trim(),
        },
      }),
      { cardId },
    );
  }

  if (type === "plan:step_start" || type === "plan:progress" || type === "plan:step_done") {
    // Prefer toolCallId targeting (one card per run_subagent). Fall back to step index.
    const stepNumber = Number(event.step);
    const hasStepNumber = Number.isFinite(stepNumber) && stepNumber >= 1;
    if (!cardId && !hasStepNumber) return message;

    return upsertCreatePlanCard(
      message,
      (card) => {
        const current = card.planRun || createEmptyPlanRun({ goal: event.goal || "" });
        const args = parseObject(card.arguments);
        const steps = [...(current.steps || [])];
        let stepIndex = -1;
        if (cardId) {
          stepIndex = steps.findIndex((step) => String(step.toolCallId || "") === cardId);
        }
        if (stepIndex < 0 && hasStepNumber) {
          while (steps.length < stepNumber) {
            steps.push({
              index: steps.length + 1,
              role: "general",
              title: "",
              status: "pending",
              summary: "",
              segments: [],
            });
          }
          stepIndex = stepNumber - 1;
        }
        if (stepIndex < 0) {
          steps.push({
            index: steps.length + 1,
            role: event.role || "general",
            title: event.title || "",
            status: "pending",
            summary: "",
            segments: [],
            toolCallId: cardId,
          });
          stepIndex = steps.length - 1;
        }

        const existing = steps[stepIndex] || {
          index: stepIndex + 1,
          role: "general",
          title: "",
          status: "pending",
          summary: "",
          segments: [],
        };
        const stopReason = readStopReason(event.stopReason) || readStopReason(existing.stopReason);
        const status = stopReason ? "incomplete"
          : event.status ||
          (type === "plan:step_start"
            ? "running"
            : type === "plan:step_done"
              ? "done"
              : existing.status);
        const outputText = String(event.output || "").trim();
        let segments = Array.isArray(existing.segments) ? [...existing.segments] : [];
        if (type === "plan:step_done" && outputText) {
          const already = segments.some(
            (segment) =>
              (segment.type === "text" || segment.type === "handoff") &&
              String(segment.text || "").trim() === outputText,
          );
          if (!already) {
            segments = [
              ...segments,
              {
                type:
                  String(event.role || existing.role || "").toLowerCase() ===
                  "summarizer"
                    ? "text"
                    : "handoff",
                text: outputText,
                isStreaming: false,
              },
            ];
          }
        }
        if (
          type === "plan:step_done" &&
          Array.isArray(event.stepSegments) &&
          event.stepSegments.length
        ) {
          segments = mergeSubagentStepSegments(segments, event.stepSegments);
        }
        if (type === "plan:step_done") {
          segments = finishStreamingTextSegments(finishThinkingSegments(segments));
        }
        steps[stepIndex] = {
          ...existing,
          index: existing.index || stepIndex + 1,
          role: event.role || existing.role,
          title: event.title || existing.title,
          status,
          ...(stopReason ? { stopReason } : {}),
          summary: event.summary ?? existing.summary,
          model: event.model || existing.model,
          sdkProvider: event.sdkProvider || existing.sdkProvider,
          taskId: event.taskId || existing.taskId || "",
          dependsOn: Array.isArray(event.dependsOn)
            ? event.dependsOn
            : existing.dependsOn || [],
          blockedBy: Array.isArray(event.blockedBy)
            ? event.blockedBy
            : existing.blockedBy || [],
          usage: normalizeUsage(event.usage) || existing.usage || null,
          toolCallId: cardId || existing.toolCallId || "",
          segments,
        };

        const runStopReason = readStopReason(current.stopReason) || stopReason;
        const phase = runStopReason ? "incomplete" : planPhaseFromSteps(steps);
        return {
          ...card,
          status: cardStatusForPhase(phase),
          displayName: planPhaseTitle(phase, { toolName: card.name }),
          planRun: {
            ...current,
            phase,
            ...(runStopReason ? { stopReason: runStopReason } : {}),
            goal:
              event.goal ||
              current.goal ||
              String(args.goal || args.prompt || "").trim(),
            steps,
          },
        };
      },
      { cardId, createIfMissing: false },
    );
  }

  return message;
}

export function settleRunningCreatePlanCards(
  message, { reason = "aborted", match, confirmCompletion = false } = {},
) {
  let changed = false;
  const terminalPhase =
    reason === "completed"
      ? "completed"
      : reason === "failed"
        ? "failed"
        : reason === "cancelled"
          ? "cancelled"
          : "aborted";
  const settleStatus =
    terminalPhase === "completed"
      ? "done"
      : terminalPhase === "cancelled"
        ? "cancelled"
        : "failed";
  const nestedToolStatus = terminalPhase === "completed" ? "done" : "error";
  const nestedSummary =
    terminalPhase === "failed"
      ? "Failed"
      : terminalPhase === "aborted"
        ? "Aborted"
        : terminalPhase === "cancelled"
          ? "Cancelled"
          : "";
  const segments = (Array.isArray(message?.segments) ? message.segments : []).map(
    (seg) => {
      if (seg?.type !== "tools" || !Array.isArray(seg.cards)) return seg;
      let cardsChanged = false;
      const cards = seg.cards.map((card) => {
        if (!isCreatePlanCard(card)) return card;
        if (typeof match === "function" && !match(card)) return card;
        const currentPhase = planCardPresentation(card).phase;
        if (currentPhase === "incomplete") return card;
        const isActive =
          String(card.status || "").toLowerCase() === "running" ||
          currentPhase === "planning" ||
          currentPhase === "executing" ||
          currentPhase === "waiting";
        const forceCancel = terminalPhase === "cancelled";
        if (!isActive && !forceCancel) return card;
        if (forceCancel && currentPhase === "cancelled") return card;
        cardsChanged = true;
        const currentRun = card.planRun || createEmptyPlanRun();
        const completionUnconfirmed = terminalPhase === "completed" &&
          !confirmCompletion && !isPlanRunComplete(currentRun);
        const phase = completionUnconfirmed ? "incomplete" : terminalPhase;
        const steps = Array.isArray(currentRun?.steps)
          ? currentRun.steps.map((step) => {
              const status = String(step?.status || "").toLowerCase();
              if (isCompletedStatus(status) && !forceCancel) return step;
              if (forceCancel && isCancelledStatus(status)) return step;
              if (completionUnconfirmed && status === "pending") return step;
              const stepSegments = (Array.isArray(step.segments) ? step.segments : []).map(
                (segment) => {
                  if (segment?.type === "thinking" && segment.isStreaming) {
                    return { ...segment, isStreaming: false };
                  }
                  if (segment?.type !== "tools" || !Array.isArray(segment.cards)) {
                    return segment;
                  }
                  return {
                    ...segment,
                    cards: segment.cards.map((toolCard) =>
                      toolCard?.status === "running"
                        ? {
                            ...toolCard,
                            status: completionUnconfirmed || isTodoToolName(toolCard.name)
                              ? "error"
                              : nestedToolStatus,
                            summary: toolCard.summary || nestedSummary,
                          }
                        : toolCard,
                    ),
                  };
                },
              );
              return {
                ...step,
                status: completionUnconfirmed ? "incomplete" : settleStatus,
                summary: step.summary || nestedSummary,
                segments: stepSegments,
              };
            })
          : currentRun?.steps;
        const finalPhase = !forceCancel && TERMINAL_PHASES.has(currentPhase)
          ? currentPhase
          : phase === "completed" && isPlanRunComplete(currentRun)
            ? planPhaseFromSteps(currentRun.steps)
            : phase;
        return {
          ...card,
          status: cardStatusForPhase(finalPhase),
          displayName: planPhaseTitle(finalPhase, { toolName: card.name }),
          planRun: { ...currentRun, phase: finalPhase, steps },
        };
      });
      if (!cardsChanged) return seg;
      changed = true;
      return { ...seg, cards };
    },
  );
  return changed ? { ...message, segments } : message;
}

function reconcileDuplicatedPlanToolCards(message) {
  const topLevelIds = new Set();
  for (const segment of Array.isArray(message?.segments) ? message.segments : []) {
    if (segment?.type !== "tools") continue;
    for (const card of segment.cards || []) {
      if (!isCreatePlanCard(card) && card?.id) topLevelIds.add(String(card.id));
    }
  }
  if (!topLevelIds.size) return message;

  const nestedCardsById = new Map();
  const segments = (message.segments || []).map((segment) => {
    if (segment?.type !== "tools" || !Array.isArray(segment.cards)) return segment;
    return {
      ...segment,
      cards: segment.cards.map((card) => {
        if (!isCreatePlanCard(card) || !isPlanRunComplete(card.planRun)) return card;
        const steps = card.planRun.steps.map((step) => ({
          ...step,
          segments: (step.segments || []).flatMap((stepSegment) => {
            if (stepSegment?.type !== "tools" || !Array.isArray(stepSegment.cards)) {
              return [stepSegment];
            }
            const cards = stepSegment.cards.filter((nestedCard) => {
              if (isTodoToolName(nestedCard?.name)) return true;
              const id = String(nestedCard?.id || "");
              if (!id || !topLevelIds.has(id)) return true;
              nestedCardsById.set(id, nestedCard);
              return false;
            });
            return cards.length ? [{ ...stepSegment, cards }] : [];
          }),
        }));
        return { ...card, planRun: { ...card.planRun, steps } };
      }),
    };
  });
  if (!nestedCardsById.size) return message;

  return {
    ...message,
    segments: segments.map((segment) => {
      if (segment?.type !== "tools" || !Array.isArray(segment.cards)) return segment;
      return {
        ...segment,
        cards: segment.cards.map((card) => {
          if (isCreatePlanCard(card)) return card;
          const nestedCard = nestedCardsById.get(String(card?.id || ""));
          return nestedCard ? { ...card, ...nestedCard } : card;
        }),
      };
    }),
  };
}

export function settleCompletedPlanToolCards(messages) {
  const list = reconcileLeakedPlanDispatchCards(Array.isArray(messages) ? messages : []);
  let pendingLegacy = null;
  const completedLegacyByMessage = new Map();
  for (const message of list) {
    if (message.role === "plan-overview") {
      if (pendingLegacy && isPlanOverviewComplete(message)) {
        completedLegacyByMessage.set(pendingLegacy.messageId, pendingLegacy.card);
      }
      pendingLegacy = null;
      continue;
    }
    for (const card of listCreatePlanCards(message)) {
      if (String(card.name || "").toLowerCase() === "create_plan") {
        pendingLegacy = { messageId: message.id, card };
      }
    }
  }
  return list.map((message) => {
    const terminalCards = listCreatePlanCards(message).filter((card) => isPlanRunComplete(card.planRun));
    const legacy = completedLegacyByMessage.get(message.id);
    if (!terminalCards.length && !legacy) return message;
    const completed = settleRunningCreatePlanCards(message, {
      reason: "completed",
      match: (card) => terminalCards.includes(card),
    });
    return reconcileDuplicatedPlanToolCards(legacy
      ? settleRunningCreatePlanCards(completed, {
        reason: "completed",
        confirmCompletion: true,
        match: (card) => card === legacy || Boolean(legacy.id && card.id === legacy.id),
      })
      : completed);
  });
}

export function findPlanStepMessageId(messages, overviewId, step) {
  const list = Array.isArray(messages) ? messages : [];
  const overviewIndex = overviewId
    ? list.findIndex((message) => message?.id === overviewId)
    : -1;
  const scope =
    overviewIndex >= 0 ? list.slice(overviewIndex + 1) : [...list].reverse();
  const match = scope.find(
    (message) => Number(message?.planStep?.step) === Number(step),
  );
  return match?.id || null;
}

export function updatePlanOverviewStepStatus(message, step, status) {
  if (!message?.planOverview || !status) return message;
  return {
    ...message,
    planOverview: {
      ...message.planOverview,
      steps: message.planOverview.steps.map((entry, index) =>
        index === step - 1 ? { ...entry, status } : entry,
      ),
    },
  };
}

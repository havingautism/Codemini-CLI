import { buildCrewProgressItems } from "../../../../src/core/crew-progress.js";
import { extractLatestTodoFromPlanSteps } from "./answer-process.js";
import { isDelegationCard, listCreatePlanCards, planCardPresentation, stripDelegationTaskPrefix } from "./plan-ui-state.js";
import { getTodoToolItems, parseMaybeJson } from "./tool-card-display.js";

function stepsOf(card) {
  return Array.isArray(card.planRun?.steps) ? card.planRun.steps.filter(Boolean) : [];
}

// Transcript updates replace changed messages. Skip rescanning immutable
// history on every streaming delta when the map is closed.
const presence = new WeakMap();
function hasBranch(message) {
  if (!message || typeof message !== "object") return false;
  if (!presence.has(message)) {
    presence.set(message, listCreatePlanCards(message).some(card =>
      isDelegationCard(card) || stepsOf(card).some(step => step.role || hasBranch(step))));
  }
  return presence.get(message);
}

export function hasCollaboration(messages, runtime) {
  return Boolean(runtime.crewWorkers?.length || runtime.crewInFlightIds?.length ||
    messages.some(hasBranch));
}

function branch(card, id) {
  const args = parseMaybeJson(card.arguments) || {};
  const steps = stepsOf(card);
  const { todoCard } = extractLatestTodoFromPlanSteps(steps, { arguments: args });
  const todos = getTodoToolItems(todoCard?.arguments, todoCard?.result);
  const { phase, stopReason } = planCardPresentation(card, {
    todoTotal: todos.length, todoCompleted: todos.filter(item => item.status === "completed").length,
  });
  const fork = card.name.toLowerCase().startsWith("fork_task");
  const usage = steps.flatMap(step => step.usage ? [step.usage] : []);
  const tokens = usage.reduce((sum, value) => sum + (Number(value.totalTokens) ||
    (Number(value.inputTokens) || 0) + (Number(value.outputTokens) || 0)), 0);
  const task = stripDelegationTaskPrefix(args.prompt || card.planRun?.goal || args.goal || card.summary);
  return {
    id, phase, stopReason, task, todos, tokens, duration: card.durationMs,
    kind: fork ? "fork" : "subagent",
    name: String(args.name || args.summary || steps[0]?.title || steps[0]?.role || args.role || "").trim(),
    worker: fork ? "" : String(args.resume || args.worker_id || args.name || ""),
    model: steps.find(step => step.model)?.model,
    summary: String(steps.at(-1)?.summary || ""),
    children: [],
  };
}

// Legacy create_plan runs carry one worker per step. The summarizer's
// usage is a turn aggregate, so it must not be shown as a worker cost.
function planStep(step, id) {
  const phase = { done: "completed", running: "executing", pending: "planning", error: "failed" }[step.status] || step.status;
  return branch({
    id, name: "run_subagent", arguments: { name: step.role, prompt: step.title },
    planRun: { phase, steps: [step.role === "summarizer" ? { ...step, usage: null } : step] },
  }, id);
}

// Group by the initiating user message, preserving the parent of nested calls.
export function collaborationGroups(messages, runtime) {
  const groups = [];
  let group = { id: "initial", title: "", nodes: [] };
  let seen = new Set();
  function visit(cards, parent) {
    for (const card of cards) {
      const id = String(card.id || "call-" + seen.size);
      if (seen.has(id)) continue;
      seen.add(id);
      if (!isDelegationCard(card)) {
        stepsOf(card).forEach((step, index) => {
          const node = step.role && planStep(step, id + ":" + index);
          if (node) parent.push(node);
          visit(listCreatePlanCards(step), node ? node.children : parent);
        });
        continue;
      }
      const node = branch(card, id);
      parent.push(node);
      visit(stepsOf(card).flatMap(listCreatePlanCards), node.children);
    }
  }
  for (const message of messages) {
    if (message.role === "you") {
      if (group.nodes.length) groups.push(group);
      group = { id: message.id || "turn-" + groups.length, title: String(message.goalState?.objective || message.text || ""), nodes: [] };
      seen = new Set();
    }
    visit(listCreatePlanCards(message), group.nodes);
  }
  if (group.nodes.length) groups.push(group);
  const crew = buildCrewProgressItems({ workers: runtime.crewWorkers, inFlightIds: runtime.crewInFlightIds });
  if (crew.length) {
    if (!groups.includes(group)) groups.push(group);
    for (const worker of crew) {
      const existing = group.nodes.findLast(node => node.worker && [worker.id, worker.name].includes(node.worker));
      const node = existing || { id: "crew-" + worker.id, children: [], todos: [] };
      node.name = worker.name || node.name || worker.id;
      node.task ||= worker.missionTitle || "";
      node.phase = worker.phase;
      node.kind = "crew";
      if (!existing) group.nodes.push(node);
    }
  }
  return groups.reverse();
}

export function flattenBranches(nodes) {
  return nodes.flatMap(node => [node, ...flattenBranches(node.children)]);
}

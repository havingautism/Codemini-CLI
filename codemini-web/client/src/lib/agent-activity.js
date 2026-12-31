import { sessionInteractionStatus, sessionRuntimeIsBusy } from "./session-ui-state.js";

function time(value) {
  return typeof value === "number" ? value : Date.parse(value) || 0;
}

function classify(row, live) {
  const interaction = sessionInteractionStatus(live.status ? live : { ...live, status: row.status });
  if (interaction === "waiting_approval" || interaction === "waiting_input") return ["attention", interaction];
  if ("pendingSpecApproval" in live ? live.pendingSpecApproval : row.specStatus === "pending_approval" || row.planStatus === "pending_spec_approval")
    return ["attention", "spec"];
  if ("pendingReflectSkill" in live ? live.pendingReflectSkill : row.planStatus === "pending_reflect_skill") return ["attention", "reflect"];
  if (live.pendingPlanApproval) return ["attention", "plan"];
  const goal = live.goalStatus ?? row.goalStatus;
  const scheduled = row.scheduledStatus;
  const status = live.status || row.status;
  if (status === "queued" || scheduled === "queued") return ["running", "queued"];
  if (sessionRuntimeIsBusy(live) || scheduled === "running" || (!live.status && status === "running"))
    return ["running", interaction || "running"];
  if (goal === "paused" || goal === "exhausted") return ["attention", goal];
  if (scheduled === "needs_attention" || live.needsAttention) return ["attention", "needs_attention"];
  if (live.crewWorkersInFlight > 0) return ["running", "crew"];
  const outcome = scheduled && scheduled !== "continued" ? scheduled : status === "idle" ? row.status : status;
  if (["failed", "interrupted", "aborted"].includes(outcome)) return ["recent", outcome];
  if (goal === "failed") return ["recent", "failed"];
  if (outcome === "completed" || goal === "completed" || (outcome === "idle" && row.lastRole === "assistant"))
    return ["recent", "completed"];
  return [];
}

export function buildActivity(snapshot, sessions, runtimes) {
  const merged = new Map(snapshot.map(row => [row.id, row]));
  for (const session of sessions) {
    const stored = merged.get(session.id);
    merged.set(session.id, { ...stored, ...session, scheduledStatus: stored?.scheduledStatus ?? session.scheduledStatus });
  }
  for (const [id, live] of Object.entries(runtimes)) {
    if (!merged.has(id) && (sessionRuntimeIsBusy(live) || sessionInteractionStatus(live))) {
      merged.set(id, { id, projectDir: live.projectDir });
    }
  }
  const groups = { attention: [], running: [], recent: [] };
  for (const row of merged.values()) {
    const live = runtimes[row.id] || {};
    const [group, reason] = classify(row, live);
    if (!group) continue;
    const project = row.projectDir || live.projectDir || "";
    const path = !project || row.isGeneral || project === "__codemini_general__" ? "" : project;
    const at = Math.max(time(row.updatedAt), row.status === "idle" ? 0 : time(row.runtimeAt), time(row.scheduledAt),
      live.status === "idle" ? 0 : time(live.updatedAt));
    groups[group].push({
      id: row.id, title: row.title || row.preview || "", path, at, reason, unbound: row.unbound,
      scheduled: !!row.scheduledStatus, goal: !!(live.goalStatus ?? row.goalStatus),
      crew: live.crewActive ?? !!(row.crewActive || row.mode === "crew"),
    });
  }
  for (const rows of Object.values(groups)) rows.sort((a, b) => b.at - a.at);
  return groups;
}

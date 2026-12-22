const STATUS = {
  starting: "goalStatusStarting",
  active: "goalStatusActive",
  paused: "goalStatusPaused",
  exhausted: "goalStatusExhausted",
  completed: "goalStatusCompleted",
  failed: "goalStatusFailed",
  cleared: "goalStatusCleared",
};

export function goalStatusKey(goal, resuming = false) {
  if (resuming) return goal.retryAcceptance ? "goalChecking" : "goalResuming";
  if (goal.recovering) return goal.checking ? "goalRetryingAcceptance" : "goalRecovering";
  if (goal.checking) return "goalChecking";
  return STATUS[goal.status] || "goalStatusStarting";
}

export function goalResumeKey(goal, resuming = false) {
  if (resuming) return goalStatusKey(goal, true);
  return goal.retryAcceptance ? "goalRetryAcceptance" : "goalResume";
}

export function findDockedGoal(messages) {
  const latest = messages.findLast(message => message.role === "you" && message.goalState);
  return ["starting", "active", "paused", "exhausted"].includes(latest?.goalState.status)
    ? latest : null;
}

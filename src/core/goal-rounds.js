export const DEFAULT_GOAL_ROUND_LIMIT = 20;

export function isGoalRoundLimit(value) {
  return value === null || (Number.isSafeInteger(value) && value > 0);
}

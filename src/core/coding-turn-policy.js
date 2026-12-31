import { classifyMemoryRoute, isSensitiveMemoryContent, isForgetMemoryRequest } from './memory-policy.js';

// These are user constraints, not task-complexity or workflow predictions.
const SUBAGENT_OPTOUT_RE = /\b(?:do not|don't|never|without)\b.{0,24}\bsub-?agents?\b|(?:不要|别|无需).{0,12}(?:子代理|子智能体)/iu;
const FORK_OPTOUT_RE = /\b(?:do not|don't|never|without)\b.{0,24}\b(?:forks?|parallel (?:tasks?|branches?))\b|(?:不要|别|无需).{0,12}(?:并行任务|并行分支|分支任务)/iu;
const DELEGATION_OPTOUT_RE = /\b(?:do not|don't|never)\s+delegate\b|(?:不要|别|无需)(?:委派|并行)/iu;

export function createCodingTurnPolicy({ text = '', memoryText = text, crewActive = false } = {}) {
  const input = String(text || '');
  const memoryInput = String(memoryText || '');
  const memoryRoute = classifyMemoryRoute(memoryInput);
  const noDelegation = DELEGATION_OPTOUT_RE.test(input);
  return {
    crewActive,
    allowSubagent: !noDelegation && !SUBAGENT_OPTOUT_RE.test(input),
    allowFork: !crewActive && !noDelegation && !FORK_OPTOUT_RE.test(input),
    memoryRoute,
    allowSaveMemory: memoryRoute.leaf === 'save_memory' && !isSensitiveMemoryContent(memoryInput),
    allowForgetMemory: isForgetMemoryRequest(memoryInput),
  };
}

export function isCodingTurnToolAllowed(policy, toolName) {
  if (toolName === 'run_subagent') return policy.allowSubagent;
  if (toolName === 'fork_task') return policy.allowFork;
  if (
    toolName === 'land_workers'
    || toolName === 'crew_rebase'
    || toolName === 'crew_status'
    || toolName === 'crew_send'
    || toolName === 'crew_inbox'
    || toolName === 'crew_plan'
    || toolName === 'crew_finish'
    || toolName === 'cancel_worker'
  ) return policy.crewActive;
  if (toolName === 'save_memory') return policy.allowSaveMemory;
  if (toolName === 'forget_memory') return policy.allowForgetMemory;
  return true;
}

/**
 * Tool policy for the coding/crew tool list. Depends on the mode only, never
 * on the turn's text, so the tools prefix stays cacheable across turns.
 * save_memory is always visible; authorization still happens at execution time.
 */
export function codingModeToolPolicy({ crewActive = false } = {}) {
  return {
    crewActive,
    allowSubagent: true,
    allowFork: !crewActive,
    allowSaveMemory: true,
    allowForgetMemory: true,
  };
}

const TURN_REFUSAL_CODE = 'TOOL_DISABLED_THIS_TURN';

/**
 * Execution-time refusals derived from this turn's text (user opt-outs,
 * non-memory turns). Returned as agent-loop forbiddenTools entries.
 */
export function codingTurnForbiddenTools(policy) {
  const out = [];
  if (!policy.allowSubagent) {
    out.push({ name: 'run_subagent', code: TURN_REFUSAL_CODE, reason: 'The user asked not to delegate this turn; do the work directly.' });
  }
  if (!policy.allowFork && !policy.crewActive) {
    out.push({ name: 'fork_task', code: TURN_REFUSAL_CODE, reason: 'The user asked not to fork or parallelize this turn; do the work directly.' });
  }
  return out.concat(memoryTurnForbiddenTools(policy));
}

export function memoryTurnForbiddenTools(policy) {
  const out = [];
  if (!policy.allowSaveMemory) {
    out.push({ name: 'save_memory', code: TURN_REFUSAL_CODE, reason: 'Only save a durable preference or memory request from the current user message. Do not use a file or external service instead.' });
  }
  if (!policy.allowForgetMemory) {
    out.push({ name: 'forget_memory', code: TURN_REFUSAL_CODE, reason: 'Only delete a stored memory when the current user message explicitly asks to forget it.' });
  }
  return out;
}

export function buildCodingTurnPolicyBlock(policy) {
  return [
    policy.crewActive
      ? 'Crew is on: every objective goes to run_subagent workers in git worktrees, even a single task. Do not implement in the parent. Do not edit the main checkout.'
      : '',
    policy.crewActive && !policy.allowSubagent
      ? 'Delegation is disabled by the user. Explain the mode conflict before implementation; do not bypass the Crew parent restrictions.'
      : '',
    !policy.crewActive && (!policy.allowSubagent || !policy.allowFork)
      ? 'The user asked not to delegate: do not use run_subagent or fork_task this turn.'
      : '',
  ].filter(Boolean).join('\n');
}

/**
 * approval_mode=auto: an `ask` that the rules could not settle goes to the
 * LLM command evaluator before a person. Low / medium risk with an "allow"
 * recommendation can run. The caller handles rejected or unavailable reviews
 * using the applicable retry and human approval policy. Rule denies and rule
 * allows (session "always allow", user config)
 * never reach the model, so they cost no tokens.
 */
import { isSandboxCommandApproval } from '../command-risk.js';

const LLM_REVIEW_ACTIONS = new Set(['shell', 'edit', 'delete', 'webfetch']);

export function shouldLlmReviewAsk({
  approvalMode,
  decision,
  isSandboxEscalation = false,
  reviewableEscalation = false,
  outsideWorkspace = false,
} = {}) {
  if (approvalMode !== 'auto') return false;
  if (decision?.effect !== 'ask') return false;
  if (!LLM_REVIEW_ACTIONS.has(decision.action)) return false;
  // Leaving the sandbox or the workspace stays a human decision, except for an
  // escalation the runtime derived from a path escape: the reviewer judges that
  // one single command.
  if ((isSandboxEscalation || decision.reason === 'sandbox_escalation') && !reviewableEscalation) return false;
  if (outsideWorkspace) return false;
  return true;
}

export function describeReviewedOperation(toolName, args = {}, action = '') {
  if (action === 'shell') {
    return { command: String(args?.command || ''), capability: 'shell command' };
  }
  if (action === 'delete') {
    const target = args?.path || args?.file || args?.file_path || args?.target || '';
    return { command: `delete ${target}`, capability: 'delete tool: remove this workspace file or directory' };
  }
  if (action === 'webfetch') {
    return { command: `fetch ${args?.url || ''}`, capability: 'web_fetch tool: HTTP GET of this URL' };
  }
  const target = args?.path || args?.file_path || args?.file || '';
  return { command: `${toolName} ${target}`.trim(), capability: `${toolName} tool: modify this workspace file` };
}

export function llmReviewAutoApproves(evaluation, config) {
  return isSandboxCommandApproval(evaluation, config);
}

function failed(reason) {
  return { risk: 'high', description: '', sideEffects: '', recommendation: 'deny', failed: true, failureReason: reason };
}

export async function reviewAskWithLlm({
  evaluate,
  toolName,
  args,
  action,
  config,
  workspaceRoot,
  capability,
  deleteTarget,
  signal,
} = {}) {
  const operation = describeReviewedOperation(toolName, args, action);
  let evaluation;
  try {
    evaluation = await evaluate({
      command: operation.command,
      config,
      workspaceRoot,
      capability: capability || operation.capability,
      ...(action === 'delete' && deleteTarget ? { deleteTarget } : {}),
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    evaluation = failed('evaluator_error');
  }
  if (!evaluation || typeof evaluation !== 'object') evaluation = failed('evaluator_error');
  if (evaluation.failed && !evaluation.failureReason) {
    evaluation = { ...evaluation, failureReason: 'evaluator_error' };
  }
  return {
    evaluation,
    risk: evaluation.failed ? '' : String(evaluation.risk || ''),
    autoApproved: llmReviewAutoApproves(evaluation, config),
    command: operation.command,
  };
}

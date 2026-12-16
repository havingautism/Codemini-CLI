/**
 * approval_mode=auto: an `ask` that the rules could not settle goes to the
 * LLM command evaluator before a person. Low / medium risk with an "allow"
 * recommendation can run. The caller handles rejected or unavailable reviews
 * using the human approval policy. Explicit denies stop before review, and
 * ordinary allows run directly unless the call requests additional access.
 */
import { isSandboxCommandApproval } from '../command-risk.js';
import { resolveAuxiliaryModel } from '../model-settings.js';
import { parsePatchText } from '../patch-parser.js';
import { redactReviewText } from './privacy.js';
import { checkedFileChange } from './change-review.js';

const LLM_REVIEW_ACTIONS = new Set(['shell', 'edit', 'delete', 'webfetch']);
const MAX_REVIEW_REQUEST_CHARS = 12000;

export function shouldLlmReviewAsk({
  approvalMode,
  decision,
  outsideWorkspace = false,
} = {}) {
  if (approvalMode !== 'auto') return false;
  if (decision?.effect !== 'ask') return false;
  if (!LLM_REVIEW_ACTIONS.has(decision.action)) return false;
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
  if (toolName === 'apply_patch') {
    const changes = parsePatchText(args.patch_text ?? args.input).map(({ type, path, movePath, chunks, content }) => ({
      type, path, ...(movePath && { moveTo: movePath }),
      ...(chunks && { hunks: chunks.length,
        oldChars: chunks.reduce((sum, hunk) => sum + hunk.oldText.length, 0),
        newChars: chunks.reduce((sum, hunk) => sum + hunk.newText.length, 0) }),
      ...(content !== undefined && { newChars: content.length }),
    }));
    return { command: 'apply_patch ' + JSON.stringify(changes), capability: 'apply_patch file operations' };
  }
  const target = args?.path || args?.file_path || args?.file || args?.ast_target?.path || '';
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
  userRequest,
  prepareFileReview,
  deleteTarget,
  signal,
} = {}) {
  signal?.throwIfAborted();
  // A trailing (or intervening) constraint can reverse the requested action.
  // Never approve on partial evidence. Oversize requests use the same fallback
  // as an unavailable reviewer, including denial in headless sessions.
  const request = userRequest ? redactReviewText(userRequest) : '';
  if (request.length > MAX_REVIEW_REQUEST_CHARS) {
    return { evaluation: failed('request_too_large'), autoApproved: false, risk: '', command: '' };
  }
  let operation;
  let change;
  try {
    if (action === 'edit') {
      const observed = toolName === 'write' ? await prepareFileReview?.() : undefined;
      change = checkedFileChange(toolName, args, observed);
    }
    operation = describeReviewedOperation(toolName, args, action);
    if (action === 'edit' && (operation.command === toolName || operation.command.length > 12000)) {
      throw new Error('Incomplete or oversized file operation');
    }
  } catch {
    return { evaluation: failed('unverifiable_operation'), autoApproved: false, risk: '', command: '' };
  }
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), resolveAuxiliaryModel(config, 'review').timeoutMs ?? 15000);
  const reviewSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  let onAbort;
  let evaluation;
  try {
    const halted = new Promise((_, reject) => {
      onAbort = () => reject(reviewSignal.reason);
      reviewSignal.addEventListener('abort', onAbort, { once: true });
    });
    evaluation = await Promise.race([halted, evaluate({
      command: operation.command,
      ...(action && action !== 'shell' && { structuredTool: { name: toolName, action, ...(change && { change }) } }),
      config,
      workspaceRoot,
      capability: redactReviewText(capability || operation.capability),
      ...(request && { userRequest: request }),
      ...(action === 'delete' && deleteTarget ? { deleteTarget } : {}),
      signal: reviewSignal,
    })]);
  } catch (error) {
    if (signal?.aborted) throw error;
    evaluation = failed(controller.signal.aborted ? 'timeout' : 'evaluator_error');
  } finally {
    clearTimeout(deadline);
    reviewSignal.removeEventListener('abort', onAbort);
  }
  signal?.throwIfAborted();
  if (!evaluation || typeof evaluation !== 'object'
    || (!evaluation.failed && (!['low', 'medium', 'high'].includes(evaluation.risk)
      || !['allow', 'deny'].includes(evaluation.recommendation)))) {
    evaluation = failed('invalid_response');
  }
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

import path from 'node:path';
import { trimInline as _trimInline } from './string-utils.js';
import {
  isRoutineProjectCommand,
  requiresCommandModelReview,
  requiresApprovalEvaluation,
  requiresDeterministicCommandApproval,
} from './command-risk.js';
import { allowAllCommandsInNoReview, evaluateCommandPolicy } from './command-policy.js';
import { getReplyLanguageName } from './reply-language.js';
import { evaluateCrewParentCommand } from './crew-shell.js';
import { buildRunFailureMessage, getToolOutputSanitizeOptions, sanitizeTextForModel } from './tool-output.js';
import { createToolRuntime, buildInvalidToolArgumentsResult, buildDoomLoopResult } from './tool-runtime.js';
import { createToolResultStore, summarizeToolResult } from './tool-result-store.js';
import {
  applyAggressiveToolPruneBeta,
  calibrationRatio,
  compactInFlightMessages,
  isAutoCompactEnabled,
  COMPACT_START_SUMMARY,
  COMPACT_START_SUMMARY_EN,
  estimateMessagesTokens,
  estimatePromptUsage,
  estimateToolDefinitionsTokens,
  isContextOverflowError,
  SHRINK_STEPS,
} from './context-compact.js';
import { normalizeModelUsage } from './model-usage.js';
import {
  markOutsideWorkspaceMutationApproved,
  markRunCommandSafeModeApproved,
  markSandboxEscalationApproved,
} from './tools.js';
import {
  alwaysAllowRules,
  permissionErrorMessage,
  resolveApprovalMode,
  resolveToolPermission,
} from './permission/index.js';
import { reviewAskWithLlm, shouldLlmReviewAsk } from './permission/llm-review.js';
import { reviewFeedback } from './permission/privacy.js';
import { MEMORY_ALWAYS_ALLOW_TOOLS } from './constants.js';
import {
  inspectOutsideWorkspaceMutation,
} from './approval-policy.js';
import { remapCrewToolArguments, crewLedgerArgumentBlock } from './crew-worktree.js';
import { requiresSandboxNetworkGrant, validateSandboxEscalationArgs, withSandboxSession } from './sandbox-policy.js';
import { resolveShellContext } from './shell-profile.js';
import { fireSkillHookEvent, formatHookContextLines } from './skill-hooks-runtime.js';
import {
  isCompletionTruncated,
} from './provider/completion-status.js';
import { isShellToolName } from './shell-tool-name.js';
import { normalizeDecisionState } from './harness/normalize.js';

export { buildInvalidToolArgumentsResult } from './tool-runtime.js';

function buildDeleteApprovalDetails(source, rawPath) {
  const existing =
    source?.approval && typeof source.approval === 'object' && !Array.isArray(source.approval)
      ? source.approval
      : {};
  const approvalPath = String(existing.path || rawPath || '').trim();
  const approvalName = String(existing.name || (approvalPath ? path.basename(approvalPath) : '') || '').trim();
  const approvalType = String(existing.type || '').trim();

  const approval = {};
  if (approvalPath) approval.path = approvalPath;
  if (approvalName) approval.name = approvalName;
  if (approvalType) approval.type = approvalType;
  return Object.keys(approval).length > 0 ? approval : undefined;
}

function buildDeleteCancellationResult(args) {
  const approval =
    args?.approval && typeof args.approval === 'object' && !Array.isArray(args.approval)
      ? args.approval
      : undefined;
  const pathValue = String(approval?.path || args?.path || '').trim();
  const nameValue = String(approval?.name || (pathValue ? path.basename(pathValue) : '') || '').trim();
  const typeValue = String(approval?.type || '').trim();
  return {
    ok: false,
    ...(pathValue ? { path: pathValue } : {}),
    ...(nameValue ? { name: nameValue } : {}),
    ...(typeValue ? { type: typeValue } : {}),
    deleted: false,
    cancelled: true,
    reason: 'User denied deletion approval'
  };
}

function buildApprovalBlockedResult(toolName, args = {}, approvalReason = '', automaticReview = false) {
  const feedback = String(approvalReason || '').trim();
  if (toolName === 'delete') {
    return {
      ...buildDeleteCancellationResult(args),
      ...(feedback ? { reason: feedback, user_feedback: feedback } : {})
    };
  }
  if (isShellToolName(toolName)) {
    return {
      blocked: true,
      cancelled: true,
      reason: feedback || 'User declined this run command.',
      ...(feedback ? { [automaticReview ? 'review_feedback' : 'user_feedback']: feedback } : {}),
      guidance: feedback
        ? 'Follow the feedback. Choose an operation with less privilege or narrower side effects. Do not rephrase or retry the same restricted operation.'
        : 'Do not retry this command or similar test/build/dev-server verification commands unless the user explicitly asks. If code edits are already complete, treat the implementation task as done: summarize the changes, set Verified to none or deferred, and hand off verification to the user or a later tester step instead of looping on the same shell command.'
    };
  }
  return {
    blocked: true,
    reason: feedback || 'Tool call requires approval in daily mode',
    ...(feedback ? { user_feedback: feedback } : {})
  };
}

function emptyToolResultMarker(toolName) {
  const name = String(toolName || 'tool').trim() || 'tool';
  return `(${name} completed with no output)`;
}

function clipToolResult(result, maxChars = 12000) {
  const raw = sanitizeTextForModel(typeof result === 'string' ? result : JSON.stringify(result));
  if (!maxChars || raw.length <= maxChars) return raw;
  return `${raw.slice(0, maxChars)}\n... [tool result truncated ${raw.length - maxChars} chars]`;
}

function compactToolResult(result, toolName, args, maxChars = 12000) {
  if (result === null || result === undefined) return 'no output';
  if (typeof result === 'string') {
    const sanitized = sanitizeTextForModel(result);
    if (sanitized.length <= maxChars) return sanitized;
    return `${sanitized.slice(0, maxChars)}\n... [tool result truncated ${sanitized.length - maxChars} chars, original: ${sanitized.length}]`;
  }
  if (typeof result !== 'object') return String(result);

  const obj = result;
  const rawLen = JSON.stringify(obj).length;

  // Read file result: { path, phase, content, ... }
  if ('path' in obj && 'phase' in obj && obj.phase === 'content') {
    const header = `[File: ${obj.path}, lines ${obj.start_line || 1}-${obj.end_line || '?'}${obj.total_lines ? ` of ${obj.total_lines}` : ''}${obj.truncated ? ', truncated' : ''}]`;
    const content = obj.content || obj.text || '';
    if (typeof content !== 'string' || content.length <= maxChars) {
      const body = typeof content === 'string' ? content : JSON.stringify(content);
      return body.length <= maxChars ? `${header}\n${body}` : `${header}\n${body.slice(0, maxChars)}\n... [omitted ${body.length - maxChars} chars, original: ${rawLen}]`;
    }
    // Keep head + tail
    const headLen = Math.floor(maxChars * 0.6);
    const tailLen = Math.floor(maxChars * 0.3);
    return `${header}\n${content.slice(0, headLen)}\n... [omitted ${content.length - headLen - tailLen} chars] ...\n${content.slice(-tailLen)}\n[original: ${rawLen} chars]`;
  }

  // File edit/write result: { path, action, ... }
  if ('path' in obj && 'action' in obj) {
    const summary = summarizeToolResult(obj);
    const diff = obj.diff || obj.patch || obj.content_preview || '';
    if (diff && typeof diff === 'string' && diff.length <= 800) {
      return `${summary}\n${diff}`;
    }
    if (diff) {
      return `${summary}\n${diff.slice(0, 800)}\n... [diff truncated, original: ${rawLen}]`;
    }
    return `${summary} [original: ${rawLen} chars]`;
  }

  // Shell command result: { stdout, stderr, code, ... }
  if ('stdout' in obj || 'stderr' in obj || 'code' in obj) {
    const command = String(obj.command || '').slice(0, 200);
    const stdout = String(obj.stdout || '').slice(0, 500);
    const stderr = String(obj.stderr || '').slice(0, 500);
    const code = obj.code ?? 0;
    const parts = [`[exit: ${code}]`];
    if (command) parts.push(`command: ${command}`);
    if (stdout) parts.push(`stdout:\n${stdout}`);
    if (stderr) parts.push(`stderr:\n${stderr}`);
    if (rawLen > 2000) parts.push(`[original: ${rawLen} chars]`);
    return parts.join('\n');
  }

  // Array results (file lists, grep results, etc.)
  if (Array.isArray(obj)) {
    const maxItems = 50;
    if (obj.length <= maxItems) {
      const serialized = JSON.stringify(obj);
      return serialized.length <= maxChars ? serialized : clipToolResult(obj, maxChars);
    }
    const kept = obj.slice(0, maxItems);
    const items = typeof kept[0] === 'string'
      ? kept.join('\n')
      : kept.map((item) => JSON.stringify(item)).join('\n');
    return `${items}\n... and ${obj.length - maxItems} more items [total: ${obj.length}, original: ${rawLen} chars]`;
  }

  // Patch result: { files: [...] }
  if ('files' in obj && Array.isArray(obj.files)) {
    return `patched ${obj.files.length} file(s): ${obj.files.slice(0, 10).join(', ')}${obj.files.length > 10 ? ` ... and ${obj.files.length - 10} more` : ''} [original: ${rawLen}]`;
  }

  // Task results
  if ('created' in obj && Array.isArray(obj.created)) {
    const crewMessage = String(obj.message || '').trim();
    if (crewMessage && (Array.isArray(obj.missions) || obj.created.some?.((item) => item?.id))) {
      return crewMessage;
    }
    return `created ${obj.created.length} task(s)`;
  }
  if ('tasks' in obj && Array.isArray(obj.tasks)) {
    return `${obj.tasks.length} task(s)`;
  }
  if ('newTodos' in obj && Array.isArray(obj.newTodos)) {
    return obj.newTodos.length > 0 ? `updated ${obj.newTodos.length} task item(s)` : 'cleared task list';
  }
  if ('newPlan' in obj) {
    return obj.newPlan ? `updated plan state (${String(obj.newPlan.status || 'draft')})` : 'cleared plan state';
  }

  // Fallback: clip with reduced limit
  return clipToolResult(obj, Math.min(maxChars, 4000));
}

function resolveRunToolFailure(toolName, toolResult) {
  if (!isShellToolName(toolName) || !toolResult || typeof toolResult !== 'object' || toolResult.background) {
    return '';
  }
  if (typeof toolResult.error === 'string' && toolResult.error.trim()) {
    return toolResult.error.trim();
  }
  return buildRunFailureMessage(toolResult);
}

// ─── Exported helpers ────────────────────────────────────────────────

function extractFileChange(toolName, result) {
  if (!result || typeof result !== 'object') return null;
  const FILE_TOOLS = new Set(['edit', 'create', 'write', 'apply_patch', 'delete']);
  if (!FILE_TOOLS.has(toolName)) return null;

  /* delete */
  if ('deleted' in result && result.deleted) {
    return { path: String(result.path || ''), action: 'delete', linesAdded: 0, linesRemoved: 0 };
  }

  /* edit / write */
  if ('path' in result && 'action' in result) {
    const action = String(result.action || '');
    if (action === 'apply_patch' && Array.isArray(result.files)) {
      return result.files
        .map((filePath) => String(filePath || '').trim())
        .filter(Boolean)
        .map((filePath) => ({
          path: filePath,
          action: 'edit',
          linesAdded: Number(result.lines_added || 0),
          linesRemoved: Number(result.lines_removed || 0),
          changedLine: Number(result.changed_line || 0),
          diffPreview: String(result.diff_preview || '')
        }));
    }
    const isCreate = action === 'create';
    const added = Number(result.lines_added || 0);
    const removed = Number(result.lines_removed || 0);
    return {
      path: String(result.path || ''),
      action: isCreate ? 'create' : 'edit',
      linesAdded: added,
      linesRemoved: removed,
      changedLine: Number(result.changed_line || 0),
      diffPreview: String(result.diff_preview || '')
    };
  }

  return null;
}

function normalizeFileChange(change) {
  if (!change || typeof change !== 'object') return null;
  const path = String(change.path || '').trim();
  if (!path) return null;
  const action = String(change.action || '').trim();
  return {
    path,
    action: action === 'create' || action === 'delete' ? action : 'edit',
    linesAdded: Number(change.linesAdded || 0),
    linesRemoved: Number(change.linesRemoved || 0),
    changedLine: Number(change.changedLine || 0),
    diffPreview: String(change.diffPreview || ''),
    changeSetId: String(change.changeSetId || ''),
    patchRef: String(change.patchRef || '')
  };
}

function fileChangeFingerprint(change) {
  return JSON.stringify({
    path: change.path,
    action: change.action,
    linesAdded: Number(change.linesAdded || 0),
    linesRemoved: Number(change.linesRemoved || 0),
    changedLine: Number(change.changedLine || 0),
    diffPreview: String(change.diffPreview || ''),
    changeSetId: String(change.changeSetId || ''),
    patchRef: String(change.patchRef || '')
  });
}

const fileChangeFingerprintSets = new WeakMap();

function appendUniqueFileChange(message, fileChange) {
  const existing = Array.isArray(message.file_changes) ? message.file_changes : [];
  const nextKey = fileChangeFingerprint(fileChange);
  let fingerprintSet = fileChangeFingerprintSets.get(message);
  if (!fingerprintSet || fingerprintSet.size !== existing.length) {
    fingerprintSet = new Set(
      existing.map((change) => fileChangeFingerprint(normalizeFileChange(change) || {}))
    );
    fileChangeFingerprintSets.set(message, fingerprintSet);
  }
  if (fingerprintSet.has(nextKey)) {
    message.file_changes = existing;
    return;
  }
  fingerprintSet.add(nextKey);
  message.file_changes = [...existing, fileChange];
}

function normalizeFileChanges(changes) {
  return (Array.isArray(changes) ? changes : [changes])
    .map(normalizeFileChange)
    .filter(Boolean);
}

export function extractToolResultMeta(toolName, result) {
  if (!result || typeof result !== 'object') return null;
  const name = String(toolName || '');

  if (['run_subagent', 'fork_task'].includes(name) && result.status === 'incomplete' && result.stopReason) {
    return { status: 'incomplete', stopReason: String(result.stopReason) };
  }

  if (name === 'tasks' && result.assignedChecklist && result.ok === true) {
    return { ok: true, newTodos: result.newTodos };
  }

  // A formatter may discard the structured failure flag, e.g. after a partial patch.
  if (result.ok === false) return { ok: false };

  if (name === 'web_search' && Array.isArray(result.results) && result.results.length) {
    const results = Array.isArray(result.results) ? result.results : [];
    const items = results
      .slice(0, 8)
      .map((item) => ({
        type: 'link',
        url: String(item?.url || '').trim(),
        title: String(item?.title || '').trim(),
        description: String(item?.description || '').trim(),
        siteName: String(item?.hostname || '').trim()
      }))
      .filter((item) => item.url);
    if (!items.length) return null;
    return {
      embedType: 'search_results',
      query: String(result.query || '').trim(),
      items
    };
  }

  if (name === 'web_fetch') {
    const targetUrl = String(result.final_url || result.url || '').trim();
    if (!targetUrl) return null;
    return {
      embedType: 'link',
      items: [{
        type: 'link',
        url: targetUrl,
        title: String(result.title || targetUrl).trim(),
        description: String(result.description || '').trim()
      }]
    };
  }

  if (name === 'preview_html' && result.artifactType === 'html') {
    const artifactPath = String(result.path || '').trim();
    if (!artifactPath) return null;
    return {
      embedType: 'html_artifact',
      path: artifactPath,
      title: String(result.title || artifactPath).trim(),
      height: Number(result.height || 560),
      byteLength: Number(result.byteLength || 0),
    };
  }

  if (!['edit', 'create', 'write', 'apply_patch', 'delete'].includes(name)) return null;
  const meta = {};
  for (const key of [
    'path',
    'action',
    'changed_line',
    'lines_added',
    'lines_removed',
    'backupPath',
    'backupRelativePath',
    'backupCreated',
    'backupReused',
    'backupSkipped',
    'backupError',
    'backupReason',
    'non_git_backup'
  ]) {
    if (result[key] !== undefined && result[key] !== null && result[key] !== '') meta[key] = result[key];
  }
  return Object.keys(meta).length ? meta : null;
}

export const trimInline = _trimInline;

export function shouldDenyHighRiskRunEvaluation(config = {}, evaluation = {}) {
  return config?.policy?.allow_dangerous_commands !== true
    && evaluation?.failed !== true
    && String(evaluation?.risk || '').toLowerCase() === 'high';
}

export function resolveShellApprovalStrategy({
  command = '',
  config = {},
  workspaceRoot = process.cwd(),
  osSandboxConfining = false,
  approvalMode = 'auto',
  platform = process.platform,
  projectIsGit = false,
} = {}) {
  const policyCheck = evaluateCommandPolicy(command, config, workspaceRoot, platform, approvalMode);
  const policyHardGate = Boolean(policyCheck.hardDeny || policyCheck.outsideSandbox);
  const deterministicGate = policyHardGate || (!allowAllCommandsInNoReview(config, approvalMode) && requiresDeterministicCommandApproval(command));
  const modelReviewRequired = requiresCommandModelReview(command);
  const shell = resolveShellContext(config, { cwd: workspaceRoot, platform }).shell;
  const sandboxFirst = osSandboxConfining && approvalMode === 'auto' && policyCheck.allowed
    && !deterministicGate && !modelReviewRequired
    && (policyCheck.readOnlyPowerShellProbe || (!/[<>(){}]/.test(command)
      && (!requiresApprovalEvaluation(command, shell, platform) || isRoutineProjectCommand(command))));
  const windowsFastLane = Boolean(
    platform === 'win32'
    && !osSandboxConfining
    && projectIsGit
    && approvalMode !== 'review'
    && !deterministicGate
    && !modelReviewRequired
    && policyCheck.allowed
    && isRoutineProjectCommand(command)
  );
  const policyBlocked = config?.policy?.safe_mode !== false
    && !policyCheck.allowed
    && policyCheck.reason !== 'blocked by dangerous command pattern';
  return {
    policyCheck,
    deterministicGate,
    sandboxFirst,
    windowsFastLane,
    policyBlocked,
    needsLlmReview: !deterministicGate && (osSandboxConfining
      ? approvalMode === 'auto' && !sandboxFirst
      : approvalMode !== 'full_access' && config?.policy?.safe_mode !== false
        && !windowsFastLane
        && (policyBlocked || requiresApprovalEvaluation(command, shell, platform))),
  };
}

const DOOM_LOOP_POLICIES = new Set(['ask', 'allow', 'deny']);

export function resolveDoomLoopPolicy(config = {}) {
  const raw = config?.permission?.doom_loop ?? config?.execution?.doom_loop ?? 'ask';
  const value = String(raw).trim().toLowerCase();
  return DOOM_LOOP_POLICIES.has(value) ? value : 'ask';
}

const NETWORK_REVIEW_CAPABILITY = 'shell command with network access for this command and its child processes only';

function commandReviewFeedback(evaluation) {
  return [
    evaluation?.failed
      ? `Automatic command review was unavailable (${evaluation.failureReason || 'evaluator_error'}).`
      : 'The automatic review did not authorize this command.',
    evaluation?.description,
    evaluation?.sideEffects,
    evaluation?.saferAlternative && `Lower-impact option: ${evaluation.saferAlternative}`,
    'Try an operation with less privilege or narrower side effects, or report the blocker.'
  ].filter(Boolean).join(' ');
}

function isAlwaysPermissionDecision(decision) {
  return decision?.always === true || decision?.reply === 'always';
}

function isApprovedPermissionDecision(decision) {
  return Boolean(decision?.approved) || isAlwaysPermissionDecision(decision);
}

async function rememberAlwaysAllows(sessionAllowRules, persistAlwaysAllow, action, saves) {
  const rules = alwaysAllowRules(action, saves);
  if (!rules.length) return rules;
  sessionAllowRules.push(...rules);
  if (typeof persistAlwaysAllow === 'function') {
    await persistAlwaysAllow(rules);
  }
  return rules;
}

function normalizeAssistantText(value) {
  return String(value || '').trim();
}

function hasTrailingToolContext(messages = []) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message || typeof message !== 'object') continue;
    if (message.role === 'tool') return true;
    if (message.role === 'assistant' || message.role === 'user') return false;
  }
  return false;
}

function isGenericCompletionText(text) {
  const normalized = normalizeAssistantText(text).toLowerCase();
  if (!normalized) return false;
  const genericPhrases = new Set([
    'done',
    'completed',
    'complete',
    'finished',
    'task completed',
    'all done',
    'ok',
    'okay',
    '已完成',
    '已完成任务',
    '完成',
    '任务完成'
  ]);
  return genericPhrases.has(normalized);
}

function shouldAskForConcreteFinalAnswer(text, messages = []) {
  if (!hasTrailingToolContext(messages)) return false;
  const normalized = normalizeAssistantText(text);
  if (!normalized) return true;
  return isGenericCompletionText(normalized);
}

function normalizeToolCallName(name) {
  return String(name || '').trim();
}

const FULL_CONTEXT_TOOL_RESULTS = new Set(['skill', 'tasks', 'web_search']);

function shouldPersistLargeToolResult(toolName, result) {
  // File tools already enforce a continuous output window. Replacing it with a
  // generic disk preview loses code and forces redundant reads.
  if (['read', 'read_ast_node'].includes(normalizeToolCallName(toolName)) && result?.bounded_read === true) return false;
  return !FULL_CONTEXT_TOOL_RESULTS.has(normalizeToolCallName(toolName));
}

// ─── Format a single tool result using per-tool formatter or fallback ──

export function formatToolResult(toolResult, toolName, args, toolRuntime, toolResultMaxChars) {
  const sanitizeOptions = getToolOutputSanitizeOptions(toolName);
  const formattedByRegistry = toolRuntime.format(toolName, toolResult, args);
  if (typeof formattedByRegistry === 'string') {
    const sanitized = sanitizeTextForModel(formattedByRegistry, sanitizeOptions);
    return sanitized.trim() ? sanitized : emptyToolResultMarker(toolName);
  }
  const fallback = compactToolResult(toolResult, toolName, args, toolResultMaxChars);
  const sanitizedFallback = sanitizeTextForModel(fallback, sanitizeOptions);
  return String(sanitizedFallback || '').trim() ? sanitizedFallback : emptyToolResultMarker(toolName);
}

// ─── Main agent loop ────────────────────────────────────────────────

export async function runAgentLoop({
  systemPrompt,
  userPrompt,
  reviewRequest = userPrompt,
  userImages = [],
  model,
  requestCompletion,
  evaluateCommand = null,
  toolRuntime: providedToolRuntime = null,
  toolRegistry: providedToolRegistry = null,
  toolHandlers = {},
  toolDefinitions = [],
  initialMessages = [],
  onEvent,
  executionMode = 'normal',
  approvalMode = 'auto',
  projectIsGit = false,
  alwaysAllowTools = [],
  sessionAllows = [],
  persistAlwaysAllow = null,
  forbiddenTools = [],
  requestToolApproval,
  unattendedCommandReview = false,
  toolResultMaxChars = 12000,
  toolFormatters = {},
  deferredDefinitions = {},
  toolResultStore = null,
  signal,
  skipAnalysisNudge = false,
  config = {},
  changeTracker = null,
  skillHooksSession = null,
  onSkillLoaded = null,
  toolDisplayLabels = {},
  toolMetadata = {},
  shouldCheckpoint = null,
  maxSteps = config?.execution?.max_steps ?? 500,
  maxIncompleteRetries = config?.execution?.incomplete_retries ?? 3,
  getTasks = null,
  onForkJoin = null,
  shouldContinueAfterText = null,
  workspaceRoot = config?.workspaceRoot || process.cwd(),
  sessionId = '',
  decisionController = null,
  episodeId = '',
  onDecision = null,
  toolGuard = null,
  completionReview = null,
  skillRoute = null,
  contextSelector = null,
  generateSummary = null,
  onCompaction = null,
}) {
  config = withSandboxSession(config, sessionId);
  const toolRuntime = providedToolRuntime || createToolRuntime({
    toolRegistry: providedToolRegistry,
    definitions: toolDefinitions,
    handlers: toolHandlers,
    formatters: toolFormatters,
    deferredDefinitions,
    displayLabels: toolDisplayLabels,
    metadata: toolMetadata,
    maxParallelCalls: config?.tools?.max_parallel_calls,
  });
  const activeToolResultStore = toolResultStore || createToolResultStore();
  const formatDisplayName = (toolName, args) => toolRuntime.displayName(toolName, args);
  const generatedSystem = systemPrompt ? { role: 'system', content: systemPrompt } : null;
  const messages = generatedSystem ? [generatedSystem] : [];
  if (Array.isArray(initialMessages) && initialMessages.length > 0) {
    messages.push(...initialMessages);
  }
  if (userPrompt) {
    // Same wire shape as a session user message with model_images.
    const images = Array.isArray(userImages) ? userImages.filter((image) => image?.data) : [];
    messages.push({
      role: 'user',
      content: images.length
        ? [{ type: 'text', text: String(userPrompt) }, ...images.map((image) => ({
          type: 'image_url',
          image_url: { url: `data:${image.mime || 'image/jpeg'};base64,${image.data}` },
        }))]
        : userPrompt,
    });
  }
  const appendModelContextMessage = (content, {
    source = 'runtime',
    reason = '',
  } = {}) => {
    const message = {
      role: 'user',
      content: String(content || ''),
      model_context: true,
      model_context_source: source,
      ...(reason ? { model_context_reason: reason } : {}),
    };
    messages.push(message);
    onEvent?.({ type: 'model:context', message });
    return message;
  };

  let finalText = '';
  let lastAssistantText = '';
  let pendingSummaryNudges = 0;
  // Doom-loop interventions that could not ask a person (headless / full access).
  let doomLoopBlocks = 0;
  const alwaysAllowSet = new Set([
    ...MEMORY_ALWAYS_ALLOW_TOOLS,
    ...(Array.isArray(alwaysAllowTools) ? alwaysAllowTools : []).map((t) => String(t))
  ]);
  const sessionAllowRules = Array.isArray(sessionAllows) ? sessionAllows : [];
  // Entries are tool names (fork-branch restriction) or
  // { name, reason, code } objects for other execution-time refusals.
  const forbiddenToolMap = new Map();
  for (const entry of Array.isArray(forbiddenTools) ? forbiddenTools : []) {
    const name = String((entry && typeof entry === 'object' ? entry.name : entry) || '').trim();
    if (!name) continue;
    forbiddenToolMap.set(name, {
      reason: entry && typeof entry === 'object' && entry.reason
        ? String(entry.reason)
        : `Tool "${name}" is not available inside a fork branch.`,
      code: entry && typeof entry === 'object' && entry.code ? String(entry.code) : 'FORK_TOOL_FORBIDDEN',
    });
  }
  let stopHookBlockCount = 0;
  async function reviewToolAccess(id, reviewOptions) {
    onEvent?.({ type: 'access:review_start', id });
    try {
      return await reviewAskWithLlm(reviewOptions);
    } finally {
      onEvent?.({ type: 'access:review_end', id });
    }
  }

  async function fireStopHooks(lastAssistantMessage = '') {
    if (!skillHooksSession) return { denied: false };
    const result = await fireSkillHookEvent({
      session: skillHooksSession,
      eventName: 'Stop',
      input: {
        stop_hook_active: stopHookBlockCount > 0,
        last_assistant_message: lastAssistantMessage,
      },
      workspaceRoot,
      onAgentEvent: onEvent
    }).catch(() => ({ denied: false }));
    if (result?.denied && stopHookBlockCount < 8) {
      stopHookBlockCount += 1;
      return result;
    }
    return { ...result, denied: false };
  }

  let step = 0;
  let stepStartedAt = 0;
  let stepOpen = false;
  const emitStepEnd = (reason) => {
    if (!stepOpen) return;
    stepOpen = false;
    if (!onEvent) return;
    const endedAt = new Date().toISOString();
    onEvent({
      type: 'step:end',
      step,
      reason,
      durationMs: Math.max(0, Date.now() - stepStartedAt),
      endedAt,
    });
  };
  const emitStepStart = () => {
    stepStartedAt = Date.now();
    stepOpen = true;
    if (onEvent) {
      onEvent({
        type: 'step:start',
        step,
        startedAt: new Date(stepStartedAt).toISOString(),
      });
    }
  };

  const stepLimit = Number.isFinite(Number(maxSteps)) ? Math.max(1, Math.min(1000, Math.floor(Number(maxSteps)))) : 500;
  const retryLimit = Number.isFinite(Number(maxIncompleteRetries)) ? Math.max(0, Math.min(10, Math.floor(Number(maxIncompleteRetries)))) : 3;
  let incompleteRetries = 0;
  let lastInputTokens = 0;
  let measuredPrefix = [];
  let promptCalibration = 1;
  let pendingCompaction = null;
  let lastCompletionIncomplete = false;
  let lastToolError = false;
  let lastToolName = '';
  let lastFailureReason = '';
  let retries = 0;
  let retrySucceeded = null;
  while (true) {
    if (step >= stepLimit) {
      const text = 'Step limit reached. Continue in a new turn to resume.';
      if (onEvent) onEvent({ type: 'checkpoint', step, reason: 'max_steps' });
      await fireStopHooks(text);
      return { text, messages, steps: step, checkpoint: true, stopReason: 'max_steps' };
    }
    step += 1;
    // 检查是否已被用户中止
    if (signal?.aborted) {
      if (onEvent) onEvent({ type: 'aborted', step });
      break;
    }
    emitStepStart();
    if (decisionController?.enabled) {
      await decisionController.evaluate({
        episodeId,
        step,
        state: normalizeDecisionState({
          stage: 'act',
          executionMode,
          stepsLeft: Math.max(0, stepLimit - step),
          budget: { stepsLeft: Math.max(0, stepLimit - step) },
          riskTier: 'low',
          toolError: lastToolError,
          lastToolError: lastFailureReason,
          lastToolName,
          retries,
          retrySucceeded,
          retryBenefit: lastToolError && !/permission|access denied|invalid.*schema|权限/i.test(lastFailureReason),
          retryLimit,
        }),
        signal,
        onDecision,
      }).catch(() => {});
    }
    const pruneResult = applyAggressiveToolPruneBeta(messages, config);
    if (pruneResult.changed) {
      messages.splice(0, messages.length, ...pruneResult.messages);
      if (onEvent) {
        onEvent({
          type: 'compact:aggressive-prune',
          tokensSaved: pruneResult.tokensSaved
        });
      }
    }
    if (typeof contextSelector === 'function') {
      const selected = await contextSelector({ messages, step }).catch(() => null);
      if (Array.isArray(selected) && selected.length > 0) messages.splice(0, messages.length, ...selected);
    }
    const tools = toolRuntime.definitions();
    const overheadTokens = estimateToolDefinitionsTokens(tools);
    const compactOptions = { generateSummary, overheadTokens, calibrationRatio: promptCalibration, signal };
    let announcedCompact = false;
    const emitCompactStart = ({ beforePct }) => {
      if (announcedCompact || pendingCompaction) return;
      announcedCompact = true;
      onEvent?.({
        type: 'compact:start',
        duringTurn: true,
        beforePct,
        summary: COMPACT_START_SUMMARY,
        summaryEn: COMPACT_START_SUMMARY_EN,
      });
    };
    const applyCompaction = (inflight) => {
      messages.splice(0, messages.length, ...inflight.messages);
      measuredPrefix = [];
      lastInputTokens = 0;
      pendingCompaction = {
        ...inflight,
        boundaryMessage: inflight.boundaryMessage ?? (inflight.mode === 'prune' ? pendingCompaction?.boundaryMessage : undefined),
      };
    };
    const measurementMatches = lastInputTokens > 0
      && measuredPrefix.every((message, index) => messages[index] === message);
    const measuredTokens = measurementMatches ? lastInputTokens : 0;
    const measuredIndex = measurementMatches ? measuredPrefix.length : -1;
    if (step > 1 && !lastCompletionIncomplete && isAutoCompactEnabled(config)) {
      const inflight = await compactInFlightMessages(messages, config, measuredTokens, {
        ...compactOptions,
        measuredIndex,
        onStart: emitCompactStart,
      });
      if (inflight.changed) applyCompaction(inflight);
    }

    let retrySource;
    let summaries;
    let sentTokens;
    let rejectedTokens;
    let overflowAttempt = 0;
    let completion;
    try {
      while (true) {
        try {
          completion = await requestCompletion({
            model, messages, tools, signal,
            ...(pendingCompaction ? { resumedContextPct: pendingCompaction.afterPct } : {}),
          });
          break;
        } catch (error) {
          if (signal?.aborted || !isContextOverflowError(error)) throw error;
          // Follow opencode: overflow recovery is automatic compaction, so it
          // stays off when context.auto_compact is false. Manual /compact still works.
          if (!isAutoCompactEnabled(config)) throw error;
          if (!retrySource) {
            // All retry targets and candidates come from the first rejected request.
            retrySource = messages.slice();
            summaries = new Map();
            rejectedTokens = pendingCompaction?.estimatedTokens ?? estimatePromptUsage({
              messages, measuredTokens, measuredIndex, overheadTokens, calibrationRatio: promptCalibration,
            });
            sentTokens = rejectedTokens;
          }
          let retry = false;
          while (overflowAttempt < SHRINK_STEPS.length) {
            const target = Math.max(1, Math.floor(rejectedTokens * SHRINK_STEPS[overflowAttempt++]));
            const candidate = await compactInFlightMessages(retrySource, config, rejectedTokens, {
              ...compactOptions,
              force: true,
              targetTokens: target,
              aggressive: true,
              summaryCache: summaries,
              onStart: emitCompactStart,
            });
            if (candidate.changed && candidate.estimatedTokens < sentTokens) {
              applyCompaction(candidate);
              sentTokens = candidate.estimatedTokens;
              retry = true;
              break;
            }
          }
          if (!retry) throw error;
        }
      }
    } catch (error) {
      if (announcedCompact || pendingCompaction) onEvent?.({ type: 'compact:skipped' });
      throw error;
    }
    if (announcedCompact && !pendingCompaction) onEvent?.({ type: 'compact:skipped' });

    // 流式请求完成后再次检查中止状态
    if (signal?.aborted) {
      if (pendingCompaction) onEvent?.({ type: 'compact:skipped' });
      emitStepEnd('abort');
      if (onEvent) onEvent({ type: 'aborted', step });
      break;
    }

    if (completion?.incomplete) {
      lastCompletionIncomplete = true;
      emitStepEnd('incomplete');
      if (++incompleteRetries > retryLimit) {
        if (pendingCompaction) onEvent?.({ type: 'compact:skipped' });
        return { text: 'Completion retry limit reached.', messages, steps: step, checkpoint: true, stopReason: 'incomplete_retries' };
      }
      continue;
    }

    incompleteRetries = 0;
    lastCompletionIncomplete = false;
    if (pendingCompaction) {
      const inflight = pendingCompaction;
      const view = inflight.messages.filter((message) => message !== generatedSystem);
      onCompaction?.({ ...inflight, messages: view });
      onEvent?.({
        type: 'compact:auto',
        mode: inflight.mode,
        threshold: inflight.threshold,
        beforePct: inflight.beforePct,
        afterPct: inflight.afterPct,
        duringTurn: true,
        tokensSaved: inflight.tokensSaved,
        estimatedTokens: inflight.estimatedTokens,
        summary: inflight.summary,
        summaryEn: inflight.summaryEn,
      });
      pendingCompaction = null;
    }
    const reportedUsage = normalizeModelUsage(completion?.usage);
    lastInputTokens = reportedUsage?.inputTokens || 0;
    measuredPrefix = lastInputTokens > 0 ? messages.slice() : [];
    if (lastInputTokens > 0) {
      promptCalibration = calibrationRatio(lastInputTokens, estimateMessagesTokens(messages) + overheadTokens);
    }
    const toolCalls = Array.isArray(completion.toolCalls) ? completion.toolCalls : [];
    const assistantText = completion.text || '';
    lastAssistantText = assistantText || lastAssistantText;

    const assistantMessage = completion?.assistantMessage
      ? {
          ...completion.assistantMessage,
          role: 'assistant',
          content: completion.assistantMessage.content ?? completion?.content ?? assistantText
        }
      : { role: 'assistant', content: completion?.content ?? assistantText };
    if (!Array.isArray(assistantMessage.tool_calls) && toolCalls.length > 0) {
      assistantMessage.tool_calls = toolCalls.map((tc) => ({
        id: tc.id,
        type: 'function',
        function: { name: tc.name, arguments: tc.arguments || '{}' }
      }));
    }
    messages.push(assistantMessage);
    if (onEvent) {
      onEvent({
        type: 'assistant:response',
        step: step,
        text: assistantText,
        toolCalls: toolCalls.map((tc) => tc.name),
        usage: completion.usage || null,
        assistantMessage
      });
    }

    if (toolCalls.length === 0) {
      if (!skipAnalysisNudge && shouldAskForConcreteFinalAnswer(assistantText, messages.slice(0, -1)) && pendingSummaryNudges < 2) {
        pendingSummaryNudges += 1;
        appendModelContextMessage(
          'You have already inspected tool results. Before stopping, check whether the task is actually complete. If it is, provide a concise final answer with specific findings or concrete next steps. If it is not, continue with the next tool call.',
          { reason: 'completion-check-nudge' },
        );
        emitStepEnd('nudge');
        continue;
      }
      finalText = assistantText;
      const stopResult = await fireStopHooks(assistantText);
      if (stopResult?.denied) {
        appendModelContextMessage(
          stopResult.reason || 'A Stop hook requires more work before this turn can finish.',
          { source: 'hook', reason: 'stop-hook' },
        );
        emitStepEnd('stop_hook');
        continue;
      }
      if (typeof shouldContinueAfterText === 'function') {
        const sealNudge = await shouldContinueAfterText(assistantText);
        const content = typeof sealNudge === 'string' ? sealNudge.trim() : String(sealNudge?.content || '').trim();
        if (content) {
          appendModelContextMessage(content, { reason: 'continue-after-text' });
          emitStepEnd('nudge');
          continue;
        }
      }
      if (typeof completionReview === 'function') {
        const review = await completionReview({ objective: userPrompt, completedWork: messages.slice(-8), step, assistantText }).catch(() => ({ choice: 'complete' }));
        if (review?.choice === 'verify_more') {
          appendModelContextMessage(review.reason || '完成度复核要求继续验证任务结果。', { reason: 'completion-review' });
          emitStepEnd('completion_review');
          continue;
        }
      }
      emitStepEnd('final');
      return { text: finalText, messages, steps: step };
    }

    pendingSummaryNudges = 0;

    const normalizedApprovalMode = resolveApprovalMode({ execution: { approval_mode: approvalMode } });
    const skipReview = normalizedApprovalMode === 'full_access';
    const allowAllCommands = allowAllCommandsInNoReview(config, normalizedApprovalMode);
    const canAskHuman = !skipReview && !unattendedCommandReview && typeof requestToolApproval === 'function';
    const shellContext = resolveShellContext(config, { cwd: workspaceRoot });
    const sandboxPolicy = shellContext.sandbox;
    const shellReviewConfig = { ...config, shell: { ...config.shell, default: shellContext.shell } };
    const osSandboxConfining = sandboxPolicy.enabled && sandboxPolicy.backend !== 'none';
    const sandboxNetworkNeedsGrant = requiresSandboxNetworkGrant(sandboxPolicy, config);

    const completionTruncated = isCompletionTruncated(completion?.finishReason);
    const {
      calls: callsWithMeta,
      visibleNames: visibleToolNames,
    } = toolRuntime.beginModelResponse(toolCalls, { completionTruncated });
    // Aliased/case-corrected names: record the registered name in history so the
    // model sees the canonical tool name on later turns instead of repeating it.
    for (const { call, toolName, requestedName } of callsWithMeta) {
      if (!requestedName || requestedName === toolName) continue;
      call.name = toolName;
      for (const tc of Array.isArray(assistantMessage.tool_calls) ? assistantMessage.tool_calls : []) {
        if (String(tc?.id || '') !== String(call.id || '')) continue;
        if (tc.function && typeof tc.function === 'object') tc.function.name = toolName;
        else if ('name' in tc) tc.name = toolName;
      }
    }

    // Approval checks first — must be done synchronously before any execution
    const approvalResults = new Map();
    let doomLoopStop = null;
    for (const { call, toolName, displayName, args, isModelVisible, isDoomLoop, repeatCount } of callsWithMeta) {
      let approvalArgs = remapCrewToolArguments(args, workspaceRoot);
      const ledgerBlock = crewLedgerArgumentBlock(args, workspaceRoot);
      if (ledgerBlock) {
        approvalResults.set(call.id, {
          approved: false,
          args,
          errorContent: clipToolResult({ error: ledgerBlock }, toolResultMaxChars),
        });
        continue;
      }
      let outsideWorkspaceApproval = null;
      if (toolName === 'skill' && typeof skillRoute === 'function') {
        const route = await skillRoute({ skillName: args?.name || '', args, step }).catch(() => ({ choice: args?.name || '', reason: 'route_error' }));
        if (route?.choice && route.choice !== args?.name && route.choice !== 'none') {
          approvalResults.set(call.id, { approved: false, args: approvalArgs, errorContent: clipToolResult({ error: `Skill route selected ${route.choice}; requested skill was not selected.`, selected_skill: route.choice }, toolResultMaxChars) });
          continue;
        }
      }
      if (unattendedCommandReview && toolName === 'request_user_input') {
        approvalResults.set(call.id, { approved: false, args: approvalArgs,
          reason: 'This task needs your input. Continue interactively to provide it.', code: 'human_input_required', source: 'policy' });
        continue;
      }
      if (!isModelVisible) {
        approvalResults.set(call.id, {
          approved: false,
          args: approvalArgs,
          errorContent: clipToolResult({
            error: `Tool "${toolName}" is not available in this model turn`,
            available_tools: visibleToolNames,
          }, toolResultMaxChars),
        });
        continue;
      }
      if (args?._invalid_json || args?._invalid_schema) {
        approvalResults.set(call.id, {
          approved: false,
          args: approvalArgs,
          errorContent: clipToolResult(buildInvalidToolArgumentsResult(toolName, args), toolResultMaxChars)
        });
        continue;
      }
      if (forbiddenToolMap.has(toolName)) {
        approvalResults.set(call.id, { approved: false, args: approvalArgs, code: 'tool_forbidden', source: 'policy' });
        continue;
      }
      let preToolContexts = [];
      const block = (reason, code, source = 'policy') => {
        const feedback = reviewFeedback(reason, code !== 'permission_denied' && isShellToolName(toolName) && approvalArgs?.command);
        approvalResults.set(call.id, { approved: false, args: approvalArgs, reason: feedback, code, source });
      };
      let hookRequiresHuman = false;
      if (skillHooksSession && toolRuntime.has(toolName)) {
        const hook = await fireSkillHookEvent({
          session: skillHooksSession,
          eventName: 'PreToolUse',
          toolName,
          input: { tool_name: toolName, tool_input: approvalArgs },
          workspaceRoot,
          onAgentEvent: onEvent,
        });
        preToolContexts = formatHookContextLines(hook, 'PreToolUse', toolName);
        if (hook.denied || hook.decision === 'defer') {
          block(hook.reason || 'Tool call blocked by a PreToolUse hook.', 'hook_blocked', 'hook');
          continue;
        }
        hookRequiresHuman = hook.decision === 'ask';
        if (hook.updatedInput && typeof hook.updatedInput === 'object') {
          approvalArgs = remapCrewToolArguments(hook.updatedInput, workspaceRoot);
        }
      }
      if (signal?.aborted) {
        block('Tool call aborted before dispatch.', 'aborted');
        continue;
      }
      const invalidArgs = toolRuntime.invalidArguments(toolName, approvalArgs);
      if (invalidArgs) {
        approvalResults.set(call.id, {
          approved: false, args: approvalArgs,
          errorContent: clipToolResult(buildInvalidToolArgumentsResult(toolName, invalidArgs), toolResultMaxChars),
        });
        continue;
      }
      const finalLedgerBlock = crewLedgerArgumentBlock(approvalArgs, workspaceRoot);
      if (finalLedgerBlock) {
        block(finalLedgerBlock, 'crew_restriction');
        continue;
      }
      const isShell = isShellToolName(toolName);
      const command = String(approvalArgs?.command || '');
      if (isShell && config?.runtime?.crew_parent_shell === true) {
        const crewShell = evaluateCrewParentCommand(command);
        if (!crewShell.allowed) {
          block(crewShell.reason, 'crew_restriction');
          continue;
        }
      }
      const policyCheck = isShell
        ? evaluateCommandPolicy(command, config, workspaceRoot, process.platform, normalizedApprovalMode)
        : { allowed: true };
      if (policyCheck.hardDeny) {
        block(policyCheck.reason, 'command_denied');
        continue;
      }
      try {
        // Preserve the separate approval contract for host file mutations.
        if (!sandboxPolicy.enabled) {
          outsideWorkspaceApproval = await inspectOutsideWorkspaceMutation({
            workspaceRoot, toolName, arguments: approvalArgs,
          });
        }
      } catch (error) {
        block('Could not inspect file mutation target: ' + error.message, 'target_inspection_failed');
        continue;
      }
      const permissionDecision = resolveToolPermission({
        toolName,
        args: approvalArgs,
        config,
        workspaceRoot,
        sessionAllows: sessionAllowRules,
        alwaysAllowTools: [...alwaysAllowSet],
        executionMode,
        shellName: shellContext.shell,
        allowAllCommands,
        outsideWorkspace: Boolean(outsideWorkspaceApproval),
      });
      if (permissionDecision.effect === 'deny') {
        block(permissionErrorMessage(permissionDecision), 'permission_denied');
        continue;
      }

      // An outside path may request one host run. Never infer a network grant
      // or replace a narrower request supplied by the tool or its hook.
      if (policyCheck.outsideSandbox && osSandboxConfining && !skipReview
          && approvalArgs.sandbox_permissions === undefined && approvalArgs.justification === undefined
          && (!sandboxNetworkNeedsGrant || approvalArgs.network_access === true)) {
        const paths = policyCheck.outsidePaths.slice(0, 3).join(', ');
        approvalArgs = {
          ...approvalArgs,
          sandbox_permissions: 'danger-full-access',
          justification: getReplyLanguageName(config) === 'English'
            ? 'This command needs a path outside the sandbox: ' + paths
            : '本条命令需要访问沙箱外路径：' + paths,
        };
      }

      if (typeof toolGuard === 'function') {
        const guard = await toolGuard({ toolName, displayName, args: approvalArgs, callId: call.id, step })
          .catch(() => ({ action: 'review', reason: 'guard_error' }));
        if (['deny', 'review', 'confirm'].includes(guard?.action)) {
          block(String(guard.reason || guard.action), 'tool_guard', 'guard');
          continue;
        }
      }
      if (isDoomLoop) {
        // permission.doom_loop (default "ask"). Headless / no approver auto-rejects
        // the ask; a rejection or a second unattended block ends the loop.
        const doomDecision = resolveToolPermission({
          toolName,
          args: approvalArgs,
          config,
          workspaceRoot,
          sessionAllows: sessionAllowRules,
          alwaysAllowTools: [...alwaysAllowSet],
          executionMode,
          approvalMode: normalizedApprovalMode,
          isDoomLoop: true,
        });
        const policy = doomDecision.effect;
        if (policy !== 'allow') {
          const canAsk = canAskHuman && policy === 'ask';
          let allowed = false;
          if (canAsk) {
            onEvent?.({ type: 'tool:doom_loop', name: toolName, id: call.id, repeats: repeatCount, action: 'ask' });
            const decision = await requestToolApproval({
              id: call.id,
              name: toolName,
              displayName,
              arguments: approvalArgs,
              approvalDetails: {
                doomLoop: { tool: toolName, repeats: repeatCount },
                permission: {
                  action: 'doom_loop',
                  effect: 'ask',
                  resources: doomDecision.resources,
                  saves: doomDecision.saves,
                },
              },
            });
            allowed = isApprovedPermissionDecision(decision);
            if (allowed && isAlwaysPermissionDecision(decision)) {
              await rememberAlwaysAllows(sessionAllowRules, persistAlwaysAllow, 'doom_loop', doomDecision.saves || ['*']);
            }
            if (allowed) toolRuntime.resetRepeatTracking();
            else doomLoopStop = { tool: toolName, repeats: repeatCount, reason: 'rejected' };
          } else {
            doomLoopBlocks += 1;
            const stop = policy === 'ask' && doomLoopBlocks >= 2;
            onEvent?.({ type: 'tool:doom_loop', name: toolName, id: call.id, repeats: repeatCount, action: stop ? 'stop' : 'block' });
            if (stop) doomLoopStop = { tool: toolName, repeats: repeatCount, reason: 'repeated' };
          }
          if (!allowed) {
            approvalResults.set(call.id, {
              approved: false,
              args: approvalArgs,
              errorContent: clipToolResult(buildDoomLoopResult(toolName, repeatCount), toolResultMaxChars),
            });
            continue;
          }
        }
      }
      let escalation;
      try {
        escalation = validateSandboxEscalationArgs(approvalArgs, { config, cwd: workspaceRoot });
      } catch (error) {
        block(error.message, 'invalid_escalation');
        continue;
      }
      if (isShell && sandboxPolicy.enabled && sandboxPolicy.backend === 'none') {
        block('The configured shell sandbox is unavailable. Shell execution is blocked.', 'sandbox_unavailable');
        continue;
      }
      const hostEscalation = isShell && escalation?.mode === 'danger-full-access';
      if (policyCheck.outsideSandbox && !hostEscalation) {
        block(skipReview ? policyCheck.reason : policyCheck.reason
          + '. Request the required sandbox permissions with a justification if no in-scope approach works.',
        'sandbox_boundary');
        continue;
      }
      const needsNetwork = isShell && sandboxNetworkNeedsGrant && approvalArgs?.network_access === true;
      if (hostEscalation && sandboxNetworkNeedsGrant && !needsNetwork) {
        block('This host escalation also requires an explicit network access request. Use a sandboxed operation if network access is unnecessary.', 'network_boundary');
        continue;
      }
      if (skipReview && (escalation || needsNetwork)) {
        block('The current sandbox settings block the requested access in No review mode.', 'sandbox_boundary');
        continue;
      }
      const mandatoryHuman = hookRequiresHuman || Boolean(outsideWorkspaceApproval)
        || (isShell && !allowAllCommands && requiresDeterministicCommandApproval(command));
      if (skipReview && mandatoryHuman) {
        block('This operation requires explicit human confirmation.', 'human_confirmation_required');
        continue;
      }

      let deleteTarget;
      const needsApproval = mandatoryHuman || Boolean(escalation) || needsNetwork
        || (!skipReview && permissionDecision.effect === 'ask');
      if (needsApproval) {
        try {
          if (toolName === 'delete') {
            deleteTarget = await toolRuntime.prepareApproval(toolName, approvalArgs);
            const approval = buildDeleteApprovalDetails({ approval: deleteTarget }, approvalArgs?.path);
            if (approval) approvalArgs = { ...approvalArgs, approval };
          } else if (isShell) {
            const approval = await toolRuntime.prepareApproval(toolName, approvalArgs);
            if (approval !== undefined) approvalArgs = { ...approvalArgs, approval };
          }
        } catch (error) {
          if (toolName === 'delete') {
            block(error.message, 'target_inspection_failed');
            continue;
          }
        }
      }

      let source = skipReview && permissionDecision.effect === 'ask' ? 'no_review' : 'rule';
      let evaluation;
      const capability = escalation
        ? (isShell ? 'shell command' : toolName + ' file operation') + ' with requested sandbox access ' + escalation.mode + (needsNetwork ? ' and network access for this command' : '')
          + '. Justification: ' + escalation.justification
        : needsNetwork ? NETWORK_REVIEW_CAPABILITY : undefined;
      if (needsApproval && !mandatoryHuman && shouldLlmReviewAsk({
        approvalMode: normalizedApprovalMode,
        decision: { ...permissionDecision, effect: 'ask' },
        outsideWorkspace: deleteTarget?.workspaceLocal === false,
      })) {
        const reviewConfig = escalation ? {
          ...shellReviewConfig,
          sandbox: { ...shellReviewConfig.sandbox, enabled: escalation.policy.enabled,
            mode: escalation.mode, ...(needsNetwork && { network: 'allow-all' }) },
        } : needsNetwork ? { ...shellReviewConfig, sandbox: { ...shellReviewConfig.sandbox, network: 'allow-all' } } : shellReviewConfig;
        const review = await reviewToolAccess(call.id, {
          evaluate: typeof evaluateCommand === 'function'
            ? evaluateCommand
            : (await import('./command-evaluator.js')).evaluateCommandWithLLM,
          toolName, args: approvalArgs, action: permissionDecision.action,
          prepareFileReview: () => toolRuntime.prepareApproval(toolName, approvalArgs),
          config: reviewConfig, workspaceRoot, capability, userRequest: reviewRequest, deleteTarget, signal,
        });
        evaluation = review.evaluation;
        onEvent?.({ type: 'access:review', name: toolName, id: call.id,
          evaluation, autoApproved: review.autoApproved, network: needsNetwork });
        if (review.autoApproved) {
          source = 'model';
        } else if ((!evaluation.failed && !evaluation.uncertain) || !canAskHuman) {
          block(commandReviewFeedback(evaluation), evaluation.failed ? 'model_unavailable' : 'model_denied', 'model');
          continue;
        }
      }
      if (needsApproval && source !== 'model') {
        if (!canAskHuman) {
          block('This operation needs tool approval from a person. Use an operation within the current permissions or report the blocker.',
            'human_confirmation_required');
          continue;
        }
        signal?.throwIfAborted();
        const singleUse = escalation || needsNetwork || mandatoryHuman
          || permissionDecision.parsed?.commands.some((part) => part.writeRedirect);
        const saves = singleUse ? [] : permissionDecision.saves;
        const decision = await requestToolApproval({
          id: call.id,
          name: toolName,
          displayName,
          arguments: approvalArgs,
          approvalDetails: {
            ...approvalArgs.approval,
            capability,
            ...(escalation && { sandboxRequestedMode: escalation.mode, justification: escalation.justification }),
            ...(needsNetwork && { networkRequested: true }),
            ...(outsideWorkspaceApproval && { outsideWorkspaceMutation: outsideWorkspaceApproval }),
            ...(evaluation && { evaluation, risk: evaluation.failed ? '' : evaluation.risk }),
            permission: {
              action: permissionDecision.action, effect: 'ask', resources: permissionDecision.resources, saves,
            },
          },
        });
        if (!isApprovedPermissionDecision(decision)) {
          block(String(decision?.reason || 'User declined tool approval.'), 'human_declined', 'human');
          continue;
        }
        source = 'human';
        if (isAlwaysPermissionDecision(decision)) {
          await rememberAlwaysAllows(sessionAllowRules, persistAlwaysAllow, permissionDecision.action, saves);
        }
        if (outsideWorkspaceApproval) {
          approvalArgs = markOutsideWorkspaceMutationApproved(approvalArgs, outsideWorkspaceApproval);
        }
      }

      if (escalation) approvalArgs = markSandboxEscalationApproved(approvalArgs);
      if (isShell && !policyCheck.allowed) approvalArgs = markRunCommandSafeModeApproved(approvalArgs);
      approvalResults.set(call.id, {
        approved: true, args: approvalArgs, source, networkAccessApproved: needsNetwork, preToolContexts,
        externalReadRoot: !sandboxPolicy.enabled && permissionDecision.externalReadRoot,
      });
    }

    // Collect results keyed by call.id, then write to messages in original order
    const resultEntries = new Map(); // call.id -> { content, error? }

    // Fork point: captured once per step, shared by every fork_task call in the
    // batch. The prefix is everything before the current assistant message (the
    // one carrying the fork calls); tool definitions are frozen at dispatch so
    // every branch serializes the same tool schemas the parent is using
    // (byte-identical prefix → vLLM APC / provider prompt-cache reuse).
    let stepForkPoint = null;
    const getStepForkPoint = () => {
      if (!stepForkPoint) {
        const lastAssistant = messages[messages.length - 1];
        stepForkPoint = {
          messages: structuredClone(messages.slice(0, -1)),
          toolDefinitions: toolRuntime.definitions(),
          parentNote: String(lastAssistant?.content || '').trim().slice(0, 600),
        };
      }
      return stepForkPoint;
    };

    // Helper to execute a single tool call
    async function executeOne({ call, args, toolName, displayName, isParallelSafe }) {
      const startedAt = Date.now();
      const approvalState = approvalResults.get(call.id) || { approved: true, args };
      const effectiveArgs = approvalState.args || args;

      if (signal?.aborted) {
        const reason = 'Tool call aborted before dispatch';
        return {
          callId: call.id,
          content: clipToolResult({ error: reason, code: 'ABORTED_BEFORE_DISPATCH' }, toolResultMaxChars),
          error: true,
          durationMs: 0,
          summary: reason,
          status: 'error',
        };
      }

      if (forbiddenToolMap.has(toolName)) {
        const { reason, code: forbiddenCode } = forbiddenToolMap.get(toolName);
        if (onEvent) {
          onEvent({ type: 'tool:blocked', name: toolName, displayName, id: call.id, arguments: effectiveArgs });
        }
        return {
          callId: call.id,
          content: JSON.stringify({ error: reason, code: forbiddenCode }),
          permissionReason: reason,
          blocked: true,
          durationMs: 0,
          summary: reason,
          status: 'blocked',
        };
      }

      if (approvalState.errorContent) {
        const summary = trimInline(approvalState.errorContent, 120);
        if (onEvent) {
          onEvent({ type: 'tool:error', name: toolName, displayName, id: call.id, arguments: effectiveArgs, durationMs: 0, summary });
        }
        return {
          callId: call.id,
          content: approvalState.errorContent,
          error: true,
          durationMs: 0,
          summary,
          status: 'error'
        };
      }

      // Grants may be revoked while a sibling operation waits for review.
      if (approvalState.externalReadRoot) {
        const current = resolveToolPermission({ toolName, args: effectiveArgs, config, workspaceRoot,
          executionMode, sessionAllows: sessionAllowRules, alwaysAllowTools: [...alwaysAllowSet] });
        if (current.effect === 'deny' || current.externalReadRoot !== approvalState.externalReadRoot) {
          Object.assign(approvalState, { approved: false, source: 'policy', code: 'permission_denied',
            reason: 'The external directory grant is no longer available.' });
        }
      }
      if (!approvalState.approved) {
        const blockedPayload = buildApprovalBlockedResult(toolName, effectiveArgs, approvalState.reason, approvalState.source === 'model');
        onEvent?.({ type: 'tool:blocked', name: toolName, displayName, id: call.id, arguments: effectiveArgs, summary: blockedPayload.reason });
        return {
          callId: call.id,
          content: JSON.stringify(blockedPayload),
          permissionReason: approvalState.code && approvalState.reason,
          blocked: true,
          summary: blockedPayload.reason || 'Tool call requires approval',
          status: 'blocked'
        };
      }

      if (!toolRuntime.has(toolName)) {
        const available = visibleToolNames.join(', ');
        const msg = `Unknown tool: "${toolName}". Available tools: ${available || '(none)'}`;
        const summary = trimInline(msg, 200);
        if (onEvent) {
          onEvent({ type: 'tool:error', name: toolName, displayName, id: call.id, arguments: effectiveArgs, durationMs: 0, summary });
        }
        return {
          callId: call.id,
          content: JSON.stringify({ error: msg }),
          error: true,
          durationMs: 0,
          summary,
          status: 'error'
        };
      }

      const { networkAccessApproved, preToolContexts = [] } = approvalState;
      if (onEvent) onEvent({ type: 'tool:start', name: toolName, displayName, id: call.id, arguments: effectiveArgs });

      let captureScope = null;
      if (!isParallelSafe && changeTracker && typeof changeTracker.begin === 'function') {
        try {
          const skipNonGitDeleteBackup = toolName === 'delete' && osSandboxConfining
            && sandboxPolicy.mode === 'workspace-write';
          captureScope = await changeTracker.begin({ toolName, args: effectiveArgs, skipNonGitDeleteBackup });
        } catch {}
      }

      let toolResult;
      try {
        signal?.throwIfAborted();
        approvalState.dispatched = true;
        toolResult = await toolRuntime.execute(toolName, effectiveArgs, {
          toolCallId: call.id,
          orchestrationId: step,
          signal,
          workspaceRoot,
          executionMode,
          approvalMode: normalizedApprovalMode,
          networkAccessApproved,
          ...(approvalState.externalReadRoot && { externalReadRoot: approvalState.externalReadRoot }),
          ...(toolName === 'fork_task' ? { forkPoint: getStepForkPoint() } : {}),
        });
      } catch (error) {
        const durationMs = Date.now() - startedAt;
        const message = error instanceof Error ? error.message : String(error);
        const permissionReason = ['FS_SANDBOX_DENIED', 'SANDBOX_UNAVAILABLE'].includes(error?.code)
          ? message : undefined;
        const summary = trimInline(message, 120);
        if (onEvent) {
          onEvent({ type: 'tool:error', name: toolName, displayName, id: call.id, arguments: effectiveArgs, durationMs, summary });
        }
        const content = clipToolResult({ error: message }, toolResultMaxChars);
        return {
          callId: call.id,
          content,
          error: true,
          durationMs,
          summary,
          permissionReason,
          executionPrevented: Boolean(permissionReason),
          status: 'error'
        };
      }

      // Image bytes from a tool (read on a png/jpg) never go into the text
      // result or hooks; they ride on the tool message as model_images.
      let toolImages = [];
      if (toolResult && typeof toolResult === 'object' && Array.isArray(toolResult.model_images)) {
        toolImages = toolResult.model_images.filter((image) => image?.data);
        const { model_images: _images, ...rest } = toolResult;
        toolResult = rest;
      }
      const durationMs = Date.now() - startedAt;
      const runFailureMessage = resolveRunToolFailure(toolName, toolResult);
      if (runFailureMessage) {
        const summary = trimInline(runFailureMessage, 120);
        if (onEvent) {
          onEvent({
            type: 'tool:error',
            name: toolName, displayName,
            id: call.id,
            arguments: effectiveArgs,
            durationMs,
            summary
          });
        }
        let formatted = formatToolResult(toolResult, toolName, effectiveArgs, toolRuntime, toolResultMaxChars);
        if (!String(formatted || '').trim() || formatted === emptyToolResultMarker(toolName)) {
          formatted = runFailureMessage;
        } else if (!/^error:/im.test(formatted)) {
          formatted = `error: ${runFailureMessage}\n\n${formatted}`;
        }
        if (shouldPersistLargeToolResult(toolName, toolResult)) {
          formatted = await activeToolResultStore.storeResultIfNeeded(call.id, formatted, toolResult);
        }
        return {
          callId: call.id,
          content: formatted,
          error: true,
          permissionReason: toolResult?.sandbox?.denied ? 'The shell command was blocked by the active sandbox.' : undefined,
          durationMs,
          summary,
          status: 'error'
        };
      }

      if (toolName === 'skill' && effectiveArgs?.name && typeof onSkillLoaded === 'function') {
        await onSkillLoaded(String(effectiveArgs.name)).catch(() => null);
      }

      const summary = summarizeToolResult(toolResult);
      const resultMeta = extractToolResultMeta(toolName, toolResult);
      /* 提取文件改动统计 */
      const declaredFileChange = extractFileChange(toolName, toolResult);
      const declaredChanges = normalizeFileChanges(declaredFileChange);
      let fileChanges = [];
      let fileChange = null;
      if (!isParallelSafe && changeTracker && typeof changeTracker.capture === 'function' && captureScope) {
        try {
          const captured = await changeTracker.capture(captureScope, {
            toolName,
            toolCallId: call.id,
            summary,
            args: effectiveArgs,
            declaredFileChanges: declaredChanges
          });
          const capturedChanges = normalizeFileChanges(captured);
          if (capturedChanges.length) {
            // Prefer oplog rows (undo ids), but keep tool diff_preview when capture omitted it.
            fileChanges = capturedChanges.map((change) => {
              if (String(change.diffPreview || '').trim()) return change;
              const declared = declaredChanges.find((item) => item.path === change.path);
              return declared?.diffPreview
                ? { ...change, diffPreview: declared.diffPreview }
                : change;
            });
            fileChange = fileChanges[0] || null;
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (onEvent) {
            onEvent({
              type: 'system_tool:error',
              id: `change-oplog-${call.id}`,
              name: 'change_oplog',
              summary: message
            });
          }
        }
      }
      if (!fileChanges.length && declaredChanges.length) {
        fileChanges = declaredChanges;
        fileChange = fileChanges[0] || null;
      }
      if (onEvent) {
        onEvent({ type: 'tool:end', name: toolName, displayName, id: call.id, arguments: effectiveArgs, durationMs, summary, fileChange, fileChanges, resultMeta });
      }

      let postToolContexts = [];
      if (skillHooksSession) {
        const postToolUse = await fireSkillHookEvent({
          session: skillHooksSession,
          eventName: 'PostToolUse',
          toolName,
          input: { tool_name: toolName, tool_input: effectiveArgs, tool_response: toolResult },
          workspaceRoot,
          onAgentEvent: onEvent
        }).catch(() => null);
        postToolContexts = formatHookContextLines(postToolUse, 'PostToolUse', toolName);
      }

      // P1b: Use per-tool formatter if available, else fallback
      let formatted = formatToolResult(toolResult, toolName, effectiveArgs, toolRuntime, toolResultMaxChars);
      const hookContexts = [...preToolContexts, ...postToolContexts].filter(Boolean);
      if (hookContexts.length > 0) {
        formatted = `${formatted}\n\n[Hook context]\n${hookContexts.join('\n')}`;
      }

      // A loaded deferred schema becomes visible on the next model response.
      if (toolName === 'tool_search' && toolResult && Array.isArray(toolResult.schemas)) {
        toolRuntime.activateSchemas(toolResult.schemas);
      }

      // P0: Persist to disk if still large
      if (shouldPersistLargeToolResult(toolName, toolResult)) {
        formatted = await activeToolResultStore.storeResultIfNeeded(call.id, formatted, toolResult);
      }

      return {
        callId: call.id,
        content: formatted,
        durationMs,
        summary,
        status: resultMeta?.status === 'incomplete' ? 'incomplete' : 'done',
        fileChange,
        fileChanges,
        resultMeta,
        ...(toolImages.length ? { modelImages: toolImages } : {}),
        toolWireName: toolResult?.toolWireName,
        memoryCandidates: toolResult?.ok !== false && Array.isArray(toolResult?.memoryCandidates)
          ? toolResult.memoryCandidates
          : [],
        workflowComplete: Boolean(toolResult?.workflowComplete),
        workflowMessage: String(toolResult?.message || toolResult?.summary || '').trim()
      };
    }

    const orderedResults = await toolRuntime.executeOrdered(callsWithMeta, {
      canRunConcurrently: (candidate) => approvalResults.get(candidate.call.id)?.approved === true,
      execute: executeOne,
    });
    for (const result of orderedResults) resultEntries.set(result.callId, result);
    const failedCall = callsWithMeta.find(({ call }) => resultEntries.get(call.id)?.error);
    const successfulCall = callsWithMeta.find(({ call }) => !resultEntries.get(call.id)?.error && !resultEntries.get(call.id)?.blocked);
    const previousFailedTool = lastToolName;
    const previousHadError = lastToolError;
    lastToolError = Boolean(failedCall);
    lastToolName = failedCall?.toolName || successfulCall?.toolName || '';
    lastFailureReason = failedCall ? String(resultEntries.get(failedCall.call.id)?.summary || '') : '';
    if (previousHadError && successfulCall?.toolName === previousFailedTool) {
      retries += 1;
      retrySucceeded = true;
    } else if (failedCall && failedCall.toolName === previousFailedTool) {
      retries += 1;
      retrySucceeded = false;
    } else {
      retrySucceeded = null;
    }
    if (typeof onForkJoin === 'function') {
      const candidates = callsWithMeta
        .filter(({ toolName }) => toolName === 'fork_task')
        .flatMap(({ call }) => resultEntries.get(call.id)?.memoryCandidates || []);
      if (candidates.length) {
        await onForkJoin(candidates).catch((error) => {
          onEvent?.({
            type: 'memory:error',
            summary: String(error?.message || error)
          });
        });
      }
    }

    // Write results to messages in original tool call order
    for (const { call, toolName, displayName, args } of callsWithMeta) {
      const entry = resultEntries.get(call.id);
      if (!entry) continue;
      const authorization = approvalResults.get(call.id);
      if (authorization?.source) {
        onEvent?.({ type: 'permission:decision', id: call.id, name: toolName,
          source: authorization.source, reason: authorization.code || (entry.permissionReason ? 'sandbox_boundary' : ''),
          executed: authorization.dispatched === true && !(entry.error && entry.executionPrevented) });
      }

      if (entry.blocked) {
        attachToolCallSessionMeta(assistantMessage, call.id, { summary: entry.summary || '', status: entry.status || 'blocked' });
        messages.push({ role: 'tool', tool_call_id: call.id, content: entry.content, tool_summary: entry.summary || '', tool_status: entry.status || 'blocked' });
        if (onEvent) {
          onEvent({ type: 'tool:result', name: toolName, displayName, id: call.id, arguments: args, content: entry.content, blocked: true, permissionReason: entry.permissionReason });
        }
        continue;
      }

      if (entry.error) {
        attachToolCallSessionMeta(assistantMessage, call.id, { durationMs: entry.durationMs, summary: entry.summary || '', status: entry.status || 'error' });
        messages.push({ role: 'tool', tool_call_id: call.id, content: entry.content, tool_duration_ms: entry.durationMs, tool_summary: entry.summary || '', tool_status: entry.status || 'error' });
        if (onEvent) {
          onEvent({ type: 'tool:result', name: toolName, displayName, id: call.id, arguments: args, content: entry.content, error: true, permissionReason: entry.permissionReason });
        }
        continue;
      }

      attachToolCallSessionMeta(assistantMessage, call.id, { durationMs: entry.durationMs, summary: entry.summary || '', status: entry.status || 'done', fileChange: entry.fileChange, fileChanges: entry.fileChanges, resultMeta: entry.resultMeta });
      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: entry.content,
        tool_duration_ms: entry.durationMs,
        tool_summary: entry.summary || '',
        tool_status: entry.status || 'done',
        ...(entry.toolWireName ? { name: entry.toolWireName } : {}),
        ...(entry.resultMeta ? { tool_result_meta: entry.resultMeta } : {}),
        ...(entry.fileChange ? { tool_file_change: entry.fileChange } : {}),
        ...(Array.isArray(entry.fileChanges) && entry.fileChanges.length > 0 ? { tool_file_changes: entry.fileChanges } : {}),
        ...(entry.modelImages ? { model_images: entry.modelImages } : {})
      });
      if (onEvent) {
        onEvent({ type: 'tool:result', name: toolName, displayName, id: call.id, arguments: args, content: entry.content, ...(entry.resultMeta?.status === 'incomplete' ? { resultMeta: entry.resultMeta } : {}), ...(entry.modelImages ? { modelImages: entry.modelImages } : {}) });
      }
    }

    let workflowCompleteText = '';
    for (const { call } of callsWithMeta) {
      const entry = resultEntries.get(call.id);
      if (entry?.workflowComplete) {
        workflowCompleteText = entry.workflowMessage || entry.summary || 'Draft created. Waiting for approval.';
        break;
      }
    }
    if (workflowCompleteText) {
      await fireStopHooks(workflowCompleteText);
      emitStepEnd('workflow');
      return { text: workflowCompleteText, messages, steps: step, workflowComplete: true };
    }
    if (doomLoopStop) {
      const stopText = doomLoopStop.reason === 'rejected'
        ? `Stopped: ${doomLoopStop.tool} was called ${doomLoopStop.repeats} times in a row with identical arguments and the repeat was not allowed.`
        : `Stopped: ${doomLoopStop.tool} kept being called with identical arguments after a repeated call was refused.`;
      emitStepEnd('doom_loop');
      return { text: [lastAssistantText, stopText].filter(Boolean).join('\n\n'), messages, steps: step, doomLoop: doomLoopStop };
    }
    if (typeof shouldCheckpoint === 'function') {
      const checkpoint = await shouldCheckpoint({
        step,
        messages,
        toolCalls,
      });
      if (checkpoint) {
        const checkpointText = lastAssistantText || '';
        if (onEvent) onEvent({ type: 'checkpoint', step });
        emitStepEnd('checkpoint');
        return {
          text: checkpointText,
          messages,
          steps: step,
          checkpoint: true,
        };
      }
    }
    emitStepEnd('tools');
  }

  emitStepEnd('abort');
  // 如果被用户中止，返回已有内容并标记
  if (signal?.aborted) {
    const fallback = lastAssistantText || '';
    return {
      text: fallback,
      messages,
      steps: step,
      aborted: true
    };
  }

  const fallback = lastAssistantText || 'Stopped before final response.';
  await fireStopHooks(fallback);
  return {
    text: fallback,
    messages,
    steps: step
  };
}

function attachToolCallSessionMeta(assistantMessage, callId, meta = {}) {
  if (!assistantMessage || !Array.isArray(assistantMessage.tool_calls)) return;
  const call = assistantMessage.tool_calls.find((tc) => String(tc?.id || '') === String(callId || ''));
  if (!call) return;
  if (Number.isFinite(Number(meta.durationMs))) call.durationMs = Number(meta.durationMs);
  if (typeof meta.summary === 'string' && meta.summary.trim()) call.summary = meta.summary.trim();
  if (typeof meta.status === 'string' && meta.status.trim()) call.status = meta.status.trim();
  if (meta.resultMeta && typeof meta.resultMeta === 'object') call.resultMeta = meta.resultMeta;
  const fileChange = normalizeFileChange(meta.fileChange);
  if (fileChange) {
    call.fileChange = fileChange;
  }
  const fileChanges = normalizeFileChanges(meta.fileChanges && meta.fileChanges.length ? meta.fileChanges : fileChange);
  if (fileChanges.length) {
    call.fileChanges = fileChanges;
    for (const change of fileChanges) appendUniqueFileChange(assistantMessage, change);
  }
}

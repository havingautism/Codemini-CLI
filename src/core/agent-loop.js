import path from 'node:path';
import { trimInline as _trimInline } from './string-utils.js';
import { captureToInbox, listInbox } from './memory-store.js';
import { createExperienceTracker } from './memory-experience-tracker.js';
import { retrieveMemories, renderRecoveryMemory, buildFailureMemoryQuery, compactMemoryHit, budgetRecoveryMemoryItems } from './memory-retriever.js';
import { isVerificationCommand, resolveMemoryEngine, shouldSkipFailureRecall } from './memory-policy.js';
import {
  isRoutineProjectCommand,
  isLowRiskCommandApproval,
  isSandboxCommandApproval,
  requiresCommandModelReview,
  requiresApprovalEvaluation,
  requiresDeterministicCommandApproval,
} from './command-risk.js';
import { evaluateCommandPolicy } from './command-policy.js';
import { evaluateCrewParentCommand } from './crew-shell.js';
import { buildRunFailureMessage, getToolOutputSanitizeOptions, sanitizeTextForModel } from './tool-output.js';
import { createToolRuntime, buildInvalidToolArgumentsResult, buildDoomLoopResult, toolCallSignature } from './tool-runtime.js';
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
  hasSandboxEscalationApproval,
  markOutsideWorkspaceMutationApproved,
  markRunCommandSafeModeApproved,
  markSandboxEscalationApproved,
} from './tools.js';
import {
  alwaysAllowRules,
  permissionErrorMessage,
  resolveToolPermission,
} from './permission/index.js';
import { reviewAskWithLlm, shouldLlmReviewAsk } from './permission/llm-review.js';
import { MEMORY_ALWAYS_ALLOW_TOOLS } from './constants.js';
import {
  inspectOutsideWorkspaceMutation,
} from './approval-policy.js';
import { remapCrewToolArguments, crewLedgerArgumentBlock } from './crew-worktree.js';
import { normalizeSandboxMode, requiresSandboxNetworkGrant, validateSandboxEscalationArgs } from './sandbox-policy.js';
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

function buildApprovalBlockedResult(toolName, args = {}, approvalReason = '') {
  const feedback = String(approvalReason || '').trim();
  if (toolName === 'delete') {
    return {
      ...buildDeleteCancellationResult(args),
      ...(feedback ? { reason: feedback, user_feedback: feedback } : {})
    };
  }
  if (isShellToolName(toolName)) {
    const command = String(args?.command || args?.cmd || '').trim();
    return {
      blocked: true,
      cancelled: true,
      reason: feedback || 'User declined this run command.',
      ...(feedback ? { user_feedback: feedback } : {}),
      ...(command ? { command } : {}),
      guidance: feedback
        ? 'Follow the user feedback and do not retry the same command unchanged.'
        : 'Do not retry this command or similar test/build/dev-server verification commands unless the user explicitly asks. If code edits are already complete, treat the implementation task as done: summarize the changes, set Verified to none or deferred, and hand off verification to the user or a later tester step instead of looping on run.'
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

// ─── Auto-capture tool errors to dream loop inbox ────────────────────

const DREAM_AUTO_CAPTURE_TOOLS = new Set([
  'edit', 'create', 'write', 'apply_patch', 'run', 'delete'
]);

const DREAM_AUTO_CAPTURE_COOLDOWN_MS = 60_000;
const lastAutoCaptureByTool = new Map();

function isAutoCaptureEnabled(config = {}) {
  return resolveMemoryEngine(config) === 'legacy'
    && config?.memory?.enabled !== false && config?.memory?.experience?.legacy_error_capture === true;
}

function shouldAutoCaptureError(toolName, message) {
  if (!DREAM_AUTO_CAPTURE_TOOLS.has(toolName)) return false;
  const now = Date.now();
  const lastTime = lastAutoCaptureByTool.get(toolName) || 0;
  if (now - lastTime < DREAM_AUTO_CAPTURE_COOLDOWN_MS) return false;
  const noisePatterns = [
    /file already exists/i,
    /no such file/i,
    /not found$/i,
    /already exists$/i,
    /cancelled/i,
    /aborted/i,
    /blocked by (?:safe mode|policy|dangerous command)/i,
    /exit 127/i,
    /command not found/i,
    /permission denied/i,
    /args\?\s/i,
    /path.*outside workspace/i,
    /escapes workspace/i
  ];
  if (noisePatterns.some((p) => p.test(message))) return false;
  lastAutoCaptureByTool.set(toolName, now);
  return true;
}

async function captureToolFailure(toolName, message, args, config = {}) {
  if (!isAutoCaptureEnabled(config)) return;
  const summary = `[${toolName}] ${String(message).slice(0, 120)}`;
  const details = args
    ? `Tool: ${toolName}\nError: ${message}\nArgs: ${JSON.stringify(args).slice(0, 300)}`
    : `Tool: ${toolName}\nError: ${message}`;
  await captureToInbox({
    scope: 'project',
    type: 'lesson',
    summary,
    details,
    source: 'auto-capture'
  });
}

async function attachRecoveryMemory(content, { toolName, args, error, config, workspaceRoot, experienceTracker, onEvent }) {
  if (resolveMemoryEngine(config) !== 'legacy'
      || config?.memory?.enabled === false || config?.memory?.retrieval?.enabled === false) return content;
  if (shouldSkipFailureRecall(error)) return content;
  const query = buildFailureMemoryQuery({ tool: toolName, args, error });
  const hits = await retrieveMemories({
    query,
    family: ['coding'],
    workspaceRoot,
    config,
    mode: 'failure'
  }).catch(() => []);
  if (!hits.length) return content;
  const visibleHits = budgetRecoveryMemoryItems(hits, config?.memory?.recovery?.max_tokens ?? 500);
  if (!visibleHits.length) return content;
  experienceTracker?.noteRecovery(visibleHits);
  if (typeof onEvent === 'function') {
    onEvent({
      type: 'memory:retrieved',
      mode: 'failure',
      tool: toolName,
      query,
      retrieved: visibleHits.map(compactMemoryHit),
      startedAt: new Date().toISOString()
    });
  }
  return `${renderRecoveryMemory(visibleHits)}\n\n${content}`;
}

function shouldAutoCaptureRunFailure(message) {
  const value = String(message || '').trim();
  if (!value) return false;
  if (/blocked by (?:safe mode|policy|dangerous command)/i.test(value)) return false;
  const now = Date.now();
  const lastTime = lastAutoCaptureByTool.get('run') || 0;
  if (now - lastTime < DREAM_AUTO_CAPTURE_COOLDOWN_MS) return false;
  lastAutoCaptureByTool.set('run', now);
  return true;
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

async function checkAutoDreamThreshold(config) {
  const threshold = Number(config?.memory?.auto_dream_threshold || 10);
  if (threshold <= 0) return false;
  try {
    const entries = await listInbox();
    return entries.length >= threshold;
  } catch {
    return false;
  }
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
  const policyCheck = evaluateCommandPolicy(command, config, workspaceRoot, platform);
  const policyHardGate = !policyCheck.allowed && /^(?:absolute path outside|relative path escapes|cd escapes|blocked protected system path|blocked command:)/i.test(policyCheck.reason || '');
  const deterministicGate = policyHardGate || requiresDeterministicCommandApproval(command);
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

function isAlwaysPermissionDecision(decision) {
  return decision?.always === true || decision?.reply === 'always';
}

function isApprovedPermissionDecision(decision) {
  return Boolean(decision?.approved) || isAlwaysPermissionDecision(decision);
}

function isPolicyHardGate(policyCheck = {}) {
  if (policyCheck.allowed !== false) return false;
  const reason = String(policyCheck.reason || '');
  return reason === 'blocked by dangerous command pattern'
    || /^(?:absolute path outside|relative path escapes|cd escapes|blocked protected system path|blocked command:)/i.test(reason);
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
  const experienceTracker = resolveMemoryEngine(config) === 'legacy'
    && config?.memory?.enabled !== false && config?.memory?.experience?.enabled !== false
    ? createExperienceTracker({ sessionId, workspaceRoot, config })
    : null;
  const settleLoop = async (payload) => {
    if (experienceTracker) await experienceTracker.flush().catch(() => {});
    return payload;
  };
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
  let lastAutoDreamCheckStep = 0;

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

  async function maybeRunAutoDream(stepNumber = 0, { force = false } = {}) {
    const interval = Math.max(1, Number(config?.memory?.auto_dream_check_interval_steps || 20));
    const normalizedStep = Math.max(1, Number(stepNumber || 1));
    if (!force && lastAutoDreamCheckStep > 0 && normalizedStep - lastAutoDreamCheckStep < interval) return;
    if (force && lastAutoDreamCheckStep === normalizedStep) return;
    lastAutoDreamCheckStep = normalizedStep;
    if (!toolRuntime.has('dream_consolidate') || config?.memory?.enabled === false) return;
    const autoDreamResult = await checkAutoDreamThreshold(config);
    if (!autoDreamResult) return;
    if (onEvent) onEvent({ type: 'dream:auto', message: 'inbox threshold reached' });
    try {
      const report = await toolRuntime.execute('dream_consolidate', {}, {
        signal,
        workspaceRoot,
        orchestrationId: `auto-dream:${normalizedStep}`,
      });
      if (onEvent) {
        onEvent({ type: 'dream:complete', report });
      }
    } catch (error) {
      if (onEvent) {
        onEvent({
          type: 'dream:complete',
          report: { ok: false, error: String(error?.message || error || 'unknown dream error') }
        });
      }
      // Auto-dream is best-effort; callers must not await this on the turn path.
    }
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
      return settleLoop({ text, messages, steps: step, checkpoint: true, stopReason: 'max_steps' });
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
        return settleLoop({ text: 'Completion retry limit reached.', messages, steps: step, checkpoint: true, stopReason: 'incomplete_retries' });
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
      void maybeRunAutoDream(step, { force: true });
      emitStepEnd('final');
      return settleLoop({ text: finalText, messages, steps: step });
    }

    pendingSummaryNudges = 0;

    const normalizedApprovalMode = ['review', 'auto', 'full_access'].includes(String(approvalMode || '').toLowerCase())
      ? String(approvalMode || '').toLowerCase()
      : 'review';
    const skipReview = normalizedApprovalMode === 'full_access';
    const shellContext = resolveShellContext(config, { cwd: workspaceRoot });
    const sandboxPolicy = shellContext.sandbox;
    const shellReviewConfig = {
      ...config,
      shell: { ...config.shell, default: shellContext.shell },
      ...(!sandboxPolicy.enabled && {
        sandbox: { ...config.sandbox, enabled: false, mode: sandboxPolicy.mode, network: 'allow-all' },
      }),
    };
    const osSandboxConfining = sandboxPolicy.enabled && sandboxPolicy.backend !== 'none';
    const readOnlySandbox = osSandboxConfining && sandboxPolicy.mode === 'read-only';
    const sandboxNetworkNeedsGrant = requiresSandboxNetworkGrant(sandboxPolicy, config);

    const completionTruncated = isCompletionTruncated(completion?.finishReason);
    const {
      calls: callsWithMeta,
      visibleNames: visibleToolNames,
    } = toolRuntime.beginModelResponse(toolCalls, { completionTruncated });

    // Approval checks first — must be done synchronously before any execution
    const approvalResults = new Map();
    let doomLoopStop = null;
    for (const { call, toolName, displayName, args, isModelVisible, isDoomLoop, repeatCount } of callsWithMeta) {
      let approved = true;
      let approvalReason = '';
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
      let preflightErrorContent = '';
      let outsideWorkspaceApproval = null;
      if (toolName === 'skill' && typeof skillRoute === 'function') {
        const route = await skillRoute({ skillName: args?.name || '', args, step }).catch(() => ({ choice: args?.name || '', reason: 'route_error' }));
        if (route?.choice && route.choice !== args?.name && route.choice !== 'none') {
          approvalResults.set(call.id, { approved: false, args: approvalArgs, errorContent: clipToolResult({ error: `Skill route selected ${route.choice}; requested skill was not selected.`, selected_skill: route.choice }, toolResultMaxChars) });
          continue;
        }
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
          const canAsk = !skipReview && policy === 'ask' && typeof requestToolApproval === 'function';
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
      if (isShellToolName(toolName) && config?.runtime?.crew_parent_shell === true) {
        const crewShell = evaluateCrewParentCommand(String(approvalArgs?.command || args?.command || ''));
        if (!crewShell.allowed) {
          approvalResults.set(call.id, {
            approved: false,
            args: approvalArgs,
            errorContent: clipToolResult({ error: crewShell.reason }, toolResultMaxChars),
          });
          continue;
        }
      }
      let sandboxEscalation = null;
      try {
        sandboxEscalation = validateSandboxEscalationArgs(args, {
          config,
          cwd: workspaceRoot,
          platform: process.platform,
        });
      } catch (error) {
        approvalResults.set(call.id, {
          approved: false,
          args: approvalArgs,
          errorContent: clipToolResult({
            error: error instanceof Error ? error.message : String(error),
          }, toolResultMaxChars),
        });
        continue;
      }
      const isSandboxEscalation = Boolean(sandboxEscalation);
      if (skipReview && sandboxPolicy.hostFallback && isShellToolName(toolName)) {
        approvalResults.set(call.id, {
          approved: false,
          args: approvalArgs,
          errorContent: clipToolResult({ error: 'Select host sandbox permissions explicitly before running PowerShell without review.' }, toolResultMaxChars),
        });
        continue;
      }
      const sandboxUnavailable = isShellToolName(toolName) && sandboxPolicy.enabled && sandboxPolicy.backend === 'none';
      if ((skipReview && isSandboxEscalation) || (sandboxUnavailable && !isSandboxEscalation)) {
        const error = sandboxUnavailable && !isSandboxEscalation
          ? 'The configured shell sandbox is unavailable. Choose full system access to run commands on the host.'
          : 'Choose the required sandbox permissions in settings before running this command.';
        approvalResults.set(call.id, {
          approved: false,
          args: approvalArgs,
          errorContent: clipToolResult({ error }, toolResultMaxChars),
        });
        continue;
      }
      const policyCheck = isShellToolName(toolName)
        ? evaluateCommandPolicy(
            String(approvalArgs?.command || args?.command || ''),
            config,
            workspaceRoot,
            process.platform,
          )
        : { allowed: true };
      if (isPolicyHardGate(policyCheck)) {
        approvalResults.set(call.id, {
          approved: false,
          args: approvalArgs,
          errorContent: clipToolResult({
            error: policyCheck.reason,
            suggestion: policyCheck.suggestion || '',
          }, toolResultMaxChars),
        });
        continue;
      }
      try {
        // OS sandbox already fences outside writes; skip the soft outside-dir review.
        if (!skipReview && !osSandboxConfining) {
          outsideWorkspaceApproval = await inspectOutsideWorkspaceMutation({
            workspaceRoot,
            toolName,
            arguments: approvalArgs
          });
        }
      } catch (error) {
        preflightErrorContent = clipToolResult({
          error: `Could not inspect file mutation target: ${error instanceof Error ? error.message : String(error)}`
        }, toolResultMaxChars);
      }
      const permissionDecision = resolveToolPermission({
        toolName,
        args: approvalArgs,
        config,
        workspaceRoot,
        platform: process.platform,
        sessionAllows: sessionAllowRules,
          alwaysAllowTools: [...alwaysAllowSet],
        executionMode,
        approvalMode: normalizedApprovalMode,
        outsideWorkspace: Boolean(outsideWorkspaceApproval),
        isSandboxEscalation,
      });
      if (preflightErrorContent) {
        approvalResults.set(call.id, {
          approved: false,
          args: approvalArgs,
          errorContent: preflightErrorContent
        });
        continue;
      }
      if (permissionDecision.effect === 'deny') {
        approvalResults.set(call.id, {
          approved: false,
          args: approvalArgs,
          errorContent: clipToolResult({ error: permissionErrorMessage(permissionDecision) }, toolResultMaxChars),
        });
        continue;
      }
      const needsApproval = !skipReview && permissionDecision.effect === 'ask';
      let deleteTarget;
      if (needsApproval && toolName === 'delete') {
        try {
          deleteTarget = await toolRuntime.prepareApproval(toolName, approvalArgs);
          if (deleteTarget !== undefined) {
            const approval = buildDeleteApprovalDetails({ approval: deleteTarget }, approvalArgs?.path);
            if (approval) approvalArgs = { ...approvalArgs, approval };
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          preflightErrorContent = clipToolResult({ error: message }, toolResultMaxChars);
        }
      }
      // approval_mode=auto: ask the command evaluator before a person.
      // Rule allows (session "always allow", user config) never get here.
      let llmApproved = false;
      let llmReview = null;
      // One review covers a requested network grant too, so a networked
      // command costs a single evaluator call.
      const llmReviewCoversNetwork = sandboxNetworkNeedsGrant && isShellToolName(toolName)
        && approvalArgs?.network_access === true;
      if (needsApproval && shouldLlmReviewAsk({
        approvalMode: normalizedApprovalMode,
        decision: permissionDecision,
        isSandboxEscalation,
        outsideWorkspace: Boolean(outsideWorkspaceApproval) || deleteTarget?.workspaceLocal === false,
      }) && !preflightErrorContent) {
        const evaluateFn = typeof evaluateCommand === 'function'
          ? evaluateCommand
          : (await import('./command-evaluator.js')).evaluateCommandWithLLM;
        llmReview = await reviewToolAccess(call.id, {
          evaluate: evaluateFn,
          toolName,
          args: approvalArgs,
          action: permissionDecision.action,
          config: shellReviewConfig,
          workspaceRoot,
          ...(llmReviewCoversNetwork ? { capability: NETWORK_REVIEW_CAPABILITY } : {}),
          deleteTarget,
          signal,
        });
        onEvent?.({
          type: 'access:review',
          name: toolName,
          id: call.id,
          command: llmReview.command,
          evaluation: llmReview.evaluation,
          autoApproved: llmReview.autoApproved,
        });
        if (llmReview.autoApproved) {
          llmApproved = true;
        } else if (isShellToolName(toolName)) {
          approvalArgs = { ...approvalArgs, _risk: llmReview.risk, _evaluation: llmReview.evaluation };
        }
      }
      if (needsApproval && !llmApproved) {
        approved = false;
        if (isShellToolName(toolName)) {
          try {
            const approval = await toolRuntime.prepareApproval(toolName, approvalArgs);
            if (approval !== undefined) {
              approvalArgs = { ...approvalArgs, approval };
            }
          } catch (_) { /* skip preview failures */ }
        }
        if (preflightErrorContent) {
          approvalResults.set(call.id, {
            approved: false,
            args: approvalArgs,
            errorContent: preflightErrorContent
          });
          continue;
        }
        if (typeof requestToolApproval === 'function') {
          const normalApprovalDetails = toolName === 'delete'
            ? approvalArgs.approval
            : (isShellToolName(toolName) ? approvalArgs.approval : undefined);
          const permissionDetails = {
            action: permissionDecision.action,
            effect: 'ask',
            resources: permissionDecision.resources,
            saves: permissionDecision.saves,
          };
          const decision = await requestToolApproval({
            id: call.id,
            name: toolName,
            displayName,
            arguments: approvalArgs,
            approvalDetails: {
              ...(normalApprovalDetails && typeof normalApprovalDetails === 'object'
                ? normalApprovalDetails
                : {}),
              ...(outsideWorkspaceApproval ? { outsideWorkspaceMutation: outsideWorkspaceApproval } : {}),
              ...(llmReview ? { risk: llmReview.risk, evaluation: llmReview.evaluation } : {}),
              permission: permissionDetails,
            }
          });
          approved = isApprovedPermissionDecision(decision);
          approvalReason = approved ? '' : String(decision?.reason || '').trim();
          if (approved && isAlwaysPermissionDecision(decision)) {
            await rememberAlwaysAllows(
              sessionAllowRules,
              persistAlwaysAllow,
              permissionDecision.action,
              permissionDecision.saves,
            );
          }
          if (approved && outsideWorkspaceApproval) {
            approvalArgs = markOutsideWorkspaceMutationApproved(
              approvalArgs,
              outsideWorkspaceApproval
            );
          }
          if (approved && isSandboxEscalation) {
            approvalArgs = markSandboxEscalationApproved(approvalArgs);
          }
        } else {
          approvalResults.set(call.id, {
            approved: false,
            args: approvalArgs,
            errorContent: clipToolResult({ error: permissionErrorMessage(permissionDecision) }, toolResultMaxChars),
          });
          continue;
        }
      }

      if (approved && !skipReview && typeof toolGuard === 'function') {
        const guard = await toolGuard({ toolName, displayName, args: approvalArgs, callId: call.id, step }).catch(() => ({ action: 'review', reason: 'guard_error' }));
        if (guard?.action === 'deny' || guard?.action === 'review' || guard?.action === 'confirm') {
          approved = false;
          approvalReason = String(guard.reason || guard.action);
        }
      }
      // The permission decision (rule, LLM review, or a person) is the
      // approval for safe-mode soft blocks such as "command not in allowlist";
      // without the marker the run tool would still refuse the command.
      if (approved && isShellToolName(toolName) && policyCheck.allowed === false) {
        approvalArgs = markRunCommandSafeModeApproved(approvalArgs);
      }
      approvalResults.set(call.id, {
        approved,
        args: approvalArgs,
        reason: approvalReason,
        userApproved: Boolean(approved && needsApproval && !llmApproved),
        llmApprovedNetwork: Boolean(llmApproved && llmReviewCoversNetwork),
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
      const originalCallSignature = skillHooksSession ? toolCallSignature(toolName, approvalState.args) : null;
      const originalNetworkApproved = approvalState.args?.network_access === true
        && (approvalState.userApproved || approvalState.llmApprovedNetwork);
      let hookApprovedNetwork = false;
      let effectiveArgs = approvalState.args || args;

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

      if (!approvalState.approved) {
        if (onEvent) onEvent({ type: 'tool:blocked', name: toolName, displayName, id: call.id, arguments: effectiveArgs });
        const blockedPayload = buildApprovalBlockedResult(toolName, effectiveArgs, approvalState.reason);
        return {
          callId: call.id,
          content: JSON.stringify(blockedPayload),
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

      // PreToolUse must run (and appear in the UI) before tool:start.
      let preToolContexts = [];
      if (skillHooksSession) {
        const preToolUse = await fireSkillHookEvent({
          session: skillHooksSession,
          eventName: 'PreToolUse',
          toolName,
          input: { tool_name: toolName, tool_input: effectiveArgs },
          workspaceRoot,
          onAgentEvent: onEvent
        });
        preToolContexts = formatHookContextLines(preToolUse, 'PreToolUse', toolName);
        if (preToolUse.denied) {
          const durationMs = Date.now() - startedAt;
          const reason = preToolUse.reason || `Blocked by a "${toolName}" pre-tool-use hook.`;
          const summary = trimInline(reason, 120);
          if (onEvent) {
            onEvent({ type: 'tool:error', name: toolName, displayName, id: call.id, arguments: effectiveArgs, durationMs, summary });
          }
          return {
            callId: call.id,
            content: clipToolResult({ error: reason }, toolResultMaxChars),
            error: true,
            durationMs,
            summary,
            status: 'error'
          };
        }
        const inputChanged = preToolUse.updatedInput && typeof preToolUse.updatedInput === 'object'
          && toolCallSignature(toolName, preToolUse.updatedInput) !== originalCallSignature;
        let hookRequiresApproval = !skipReview && preToolUse.decision === 'ask'
          && (!approvalState.userApproved || inputChanged);
        if (preToolUse.updatedInput && typeof preToolUse.updatedInput === 'object') {
          effectiveArgs = preToolUse.updatedInput;
          const updatedPolicyCheck = isShellToolName(toolName)
            ? evaluateCommandPolicy(
                String(effectiveArgs?.command || ''),
                config,
                workspaceRoot,
                process.platform,
              )
            : { allowed: true };
          if (isPolicyHardGate(updatedPolicyCheck)) {
            const reason = updatedPolicyCheck.reason;
            return {
              callId: call.id,
              content: clipToolResult({ error: reason }, toolResultMaxChars),
              blocked: true,
              durationMs: Date.now() - startedAt,
              summary: reason,
              status: 'blocked'
            };
          }
          const hookPermission = resolveToolPermission({
            toolName,
            args: effectiveArgs,
            config,
            workspaceRoot,
            platform: process.platform,
            sessionAllows: sessionAllowRules,
          alwaysAllowTools: [...alwaysAllowSet],
            executionMode,
            approvalMode: normalizedApprovalMode,
          });
          if (hookPermission.effect === 'deny') {
            const reason = permissionErrorMessage(hookPermission);
            return {
              callId: call.id,
              content: clipToolResult({ error: reason }, toolResultMaxChars),
              blocked: true,
              durationMs: Date.now() - startedAt,
              summary: reason,
              status: 'blocked'
            };
          }
          hookRequiresApproval = hookRequiresApproval || (!skipReview && hookPermission.effect === 'ask');
        }
        if (hookRequiresApproval) {
          if (typeof requestToolApproval !== 'function') {
            const reason = preToolUse.decision === 'ask'
              ? 'A PreToolUse hook requires approval.'
              : 'Hook-modified tool input requires approval.';
            return {
              callId: call.id,
              content: clipToolResult({ error: reason }, toolResultMaxChars),
              blocked: true,
              durationMs: Date.now() - startedAt,
              summary: reason,
              status: 'blocked'
            };
          }
          const decision = await requestToolApproval({
            id: call.id,
            name: toolName,
            displayName,
            arguments: effectiveArgs,
          });
          if (!isApprovedPermissionDecision(decision)) {
            const reason = preToolUse.decision === 'ask'
              ? 'Tool use requested by a PreToolUse hook was not approved.'
              : 'Hook-modified tool input was not approved.';
            return {
              callId: call.id,
              content: clipToolResult({ error: reason }, toolResultMaxChars),
              blocked: true,
              durationMs: Date.now() - startedAt,
              summary: reason,
              status: 'blocked'
            };
          }
          hookApprovedNetwork = isShellToolName(toolName) && effectiveArgs?.network_access === true;
        }
        if (preToolUse.decision === 'defer') {
          const reason = 'Tool call deferred by a PreToolUse hook.';
          return {
            callId: call.id,
            content: clipToolResult({ error: reason }, toolResultMaxChars),
            blocked: true,
            durationMs: Date.now() - startedAt,
            summary: reason,
            status: 'blocked'
          };
        }
      }

      const invalidArgs = toolRuntime.invalidArguments(toolName, effectiveArgs);
      if (invalidArgs) {
        const invalid = buildInvalidToolArgumentsResult(toolName, invalidArgs);
        const summary = trimInline(invalid.reason, 120);
        if (onEvent) {
          onEvent({ type: 'tool:error', name: toolName, displayName, id: call.id, arguments: effectiveArgs, durationMs: Date.now() - startedAt, summary });
        }
        return {
          callId: call.id,
          content: clipToolResult(invalid, toolResultMaxChars),
          error: true,
          durationMs: Date.now() - startedAt,
          summary,
          status: 'error',
        };
      }

      let networkAccessApproved = false;
      const approvedHostEscalation = hasSandboxEscalationApproval(effectiveArgs)
        && normalizeSandboxMode(effectiveArgs?.sandbox_permissions) === 'danger-full-access';
      if (sandboxNetworkNeedsGrant && isShellToolName(toolName)
          && effectiveArgs?.network_access === true && !approvedHostEscalation) {
        let networkDecision;
        let networkLlmReview = null;
        if (skipReview) {
          networkDecision = {
            approved: false,
            reason: 'Network access is disabled by the active sandbox settings.',
          };
        } else if (hookApprovedNetwork || (originalNetworkApproved
          && (!skillHooksSession || toolCallSignature(toolName, effectiveArgs) === originalCallSignature))) {
          networkDecision = { approved: true };
        } else if (normalizedApprovalMode === 'auto' && (networkLlmReview = await reviewToolAccess(call.id, {
          evaluate: typeof evaluateCommand === 'function'
            ? evaluateCommand
            : (await import('./command-evaluator.js')).evaluateCommandWithLLM,
          toolName,
          args: effectiveArgs,
          action: 'shell',
          config: shellReviewConfig,
          workspaceRoot,
          capability: NETWORK_REVIEW_CAPABILITY,
          signal,
        })).autoApproved) {
          onEvent?.({ type: 'access:review', name: toolName, id: call.id, command: networkLlmReview.command, evaluation: networkLlmReview.evaluation, autoApproved: true, network: true });
          networkDecision = { approved: true };
        } else if (typeof requestToolApproval === 'function') {
          const decision = await requestToolApproval({
            id: `${call.id}-network`,
            name: toolName,
            displayName,
            arguments: {
              ...effectiveArgs,
              capability: 'Network access for this command and its child processes only',
            },
            approvalDetails: {
              ...(networkLlmReview ? { risk: networkLlmReview.risk, evaluation: networkLlmReview.evaluation } : {}),
              permission: {
                action: 'shell',
                effect: 'ask',
                resources: [String(effectiveArgs?.command || '')],
                saves: [],
              },
              network: true,
            },
          });
          networkDecision = {
            approved: isApprovedPermissionDecision(decision),
            reason: decision?.reason,
          };
        } else {
          networkDecision = {
            approved: false,
            reason: 'Network access needs approval, and nobody is present to give it',
          };
        }
        if (!networkDecision.approved) {
          return { callId: call.id, content: clipToolResult({ error: networkDecision.reason || 'Network access denied' }, toolResultMaxChars), blocked: true, status: 'blocked' };
        }
        networkAccessApproved = true;
      }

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
        toolResult = await toolRuntime.execute(toolName, effectiveArgs, {
          rawArguments: call.arguments,
          toolCallId: call.id,
          orchestrationId: step,
          signal,
          workspaceRoot,
          executionMode,
          approvalMode: normalizedApprovalMode,
          networkAccessApproved,
          ...(toolName === 'fork_task' ? { forkPoint: getStepForkPoint() } : {}),
        });
      } catch (error) {
        const durationMs = Date.now() - startedAt;
        const message = error instanceof Error ? error.message : String(error);
        const summary = trimInline(message, 120);
        if (onEvent) {
          onEvent({ type: 'tool:error', name: toolName, displayName, id: call.id, arguments: effectiveArgs, durationMs, summary });
        }
        experienceTracker?.recordAttempt({ tool: toolName, args: effectiveArgs, result: 'failure', error: message });
        if (!experienceTracker && isAutoCaptureEnabled(config) && shouldAutoCaptureError(toolName, message)) {
          await captureToolFailure(toolName, message, effectiveArgs, config).catch(() => {});
        }
        const content = await attachRecoveryMemory(
          clipToolResult({ error: message }, toolResultMaxChars),
          { toolName, args: effectiveArgs, error: message, config, workspaceRoot, experienceTracker, onEvent }
        );
        return {
          callId: call.id,
          content,
          error: true,
          durationMs,
          summary,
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
        if (!experienceTracker && isAutoCaptureEnabled(config) && shouldAutoCaptureRunFailure(runFailureMessage)) {
          await captureToolFailure(toolName, runFailureMessage, effectiveArgs, config).catch(() => {});
        }
        experienceTracker?.recordAttempt({
          tool: toolName,
          args: effectiveArgs,
          result: 'failure',
          error: runFailureMessage
        });
        let formatted = formatToolResult(toolResult, toolName, effectiveArgs, toolRuntime, toolResultMaxChars);
        if (!String(formatted || '').trim() || formatted === emptyToolResultMarker(toolName)) {
          formatted = runFailureMessage;
        } else if (!/^error:/im.test(formatted)) {
          formatted = `error: ${runFailureMessage}\n\n${formatted}`;
        }
        formatted = await attachRecoveryMemory(formatted, {
          toolName,
          args: effectiveArgs,
          error: runFailureMessage,
          config,
          workspaceRoot,
          experienceTracker,
          onEvent
        });
        if (shouldPersistLargeToolResult(toolName, toolResult)) {
          formatted = await activeToolResultStore.storeResultIfNeeded(call.id, formatted, toolResult);
        }
        return {
          callId: call.id,
          content: formatted,
          error: true,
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

      if (toolResult && typeof toolResult === 'object' && toolResult.error) {
        const errMsg = String(toolResult.error).slice(0, 120);
        experienceTracker?.recordAttempt({ tool: toolName, args: effectiveArgs, result: 'failure', error: errMsg });
        if (!experienceTracker && isAutoCaptureEnabled(config) && shouldAutoCaptureError(toolName, errMsg)) {
          await captureToolFailure(toolName, errMsg, effectiveArgs, config).catch(() => {});
        }
      } else {
        experienceTracker?.recordAttempt({ tool: toolName, args: effectiveArgs, result: 'success' });
        if (typeof effectiveArgs?.command === 'string' && isVerificationCommand(effectiveArgs.command)) {
          experienceTracker?.noteVerification({ type: 'test_exit_zero', tool: toolName });
        }
      }

      // P1b: Use per-tool formatter if available, else fallback
      let formatted = formatToolResult(toolResult, toolName, effectiveArgs, toolRuntime, toolResultMaxChars);
      const hookContexts = [...preToolContexts, ...postToolContexts].filter(Boolean);
      if (hookContexts.length > 0) {
        formatted = `${formatted}\n\n[Hook context]\n${hookContexts.join('\n')}`;
      }
      if (toolResult && typeof toolResult === 'object' && toolResult.error) {
        formatted = await attachRecoveryMemory(formatted, {
          toolName,
          args: effectiveArgs,
          error: toolResult.error,
          config,
          workspaceRoot,
          experienceTracker,
          onEvent
        });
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
        status: 'done',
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

      if (entry.blocked) {
        attachToolCallSessionMeta(assistantMessage, call.id, { summary: entry.summary || '', status: entry.status || 'blocked' });
        messages.push({ role: 'tool', tool_call_id: call.id, content: entry.content, tool_summary: entry.summary || '', tool_status: entry.status || 'blocked' });
        if (onEvent) {
          onEvent({ type: 'tool:result', name: toolName, displayName, id: call.id, arguments: args, content: entry.content, blocked: true });
        }
        continue;
      }

      if (entry.error) {
        attachToolCallSessionMeta(assistantMessage, call.id, { durationMs: entry.durationMs, summary: entry.summary || '', status: entry.status || 'error' });
        messages.push({ role: 'tool', tool_call_id: call.id, content: entry.content, tool_duration_ms: entry.durationMs, tool_summary: entry.summary || '', tool_status: entry.status || 'error' });
        if (onEvent) {
          onEvent({ type: 'tool:result', name: toolName, displayName, id: call.id, arguments: args, content: entry.content, error: true });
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
        onEvent({ type: 'tool:result', name: toolName, displayName, id: call.id, arguments: args, content: entry.content, ...(entry.modelImages ? { modelImages: entry.modelImages } : {}) });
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
      void maybeRunAutoDream(step, { force: true });
      await fireStopHooks(workflowCompleteText);
      emitStepEnd('workflow');
      return settleLoop({ text: workflowCompleteText, messages, steps: step, workflowComplete: true });
    }
    if (doomLoopStop) {
      const stopText = doomLoopStop.reason === 'rejected'
        ? `Stopped: ${doomLoopStop.tool} was called ${doomLoopStop.repeats} times in a row with identical arguments and the repeat was not allowed.`
        : `Stopped: ${doomLoopStop.tool} kept being called with identical arguments after a repeated call was refused.`;
      emitStepEnd('doom_loop');
      return settleLoop({ text: [lastAssistantText, stopText].filter(Boolean).join('\n\n'), messages, steps: step, doomLoop: doomLoopStop });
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
        return settleLoop({
          text: checkpointText,
          messages,
          steps: step,
          checkpoint: true,
        });
      }
    }
    emitStepEnd('tools');
  }

  emitStepEnd('abort');
  // 如果被用户中止，返回已有内容并标记
  if (signal?.aborted) {
    const fallback = lastAssistantText || '';
    return settleLoop({
      text: fallback,
      messages,
      steps: step,
      aborted: true
    });
  }

  const fallback = lastAssistantText || 'Stopped before final response.';
  void maybeRunAutoDream(step, { force: true });
  await fireStopHooks(fallback);
  return settleLoop({
    text: fallback,
    messages,
    steps: step
  });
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

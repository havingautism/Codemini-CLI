import fs from 'node:fs/promises';
import path from 'node:path';
import { getSessionsDir } from './paths.js';
import { normalizePlanState } from './plan-state.js';
import { normalizeSpecState } from './spec-state.js';
import { normalizeTodos } from './todo-state.js';
import { normalizeCrewState } from './crew-store.js';
import { ensureSessionTitleEmoji, stripInternalTitleContext } from './session-title.js';
import { sanitizeTiming } from './usage-timing.js';
import { stripStoredMemoryBlocks } from './turn-context.js';
import { isShellToolName } from './shell-tool-name.js';
import { redactReviewText, storedShellInput } from './permission/privacy.js';
import {
  deleteSessionFromSqlite,
  listSessionsFromSqlite,
  loadSessionFromSqlite,
  rememberSessionMessageRefs,
  saveSessionToSqlite,
  sessionMessageWriteStart
} from './session-sqlite-store.js';

const ALLOWED_ROLES = new Set(['system', 'user', 'assistant', 'tool']);
const SESSION_LEGACY_EXT = '.json';
const SESSION_JSONL_EXT = '.jsonl';
const SESSION_INDEX_FILE = 'index.json';
const SESSION_INDEX_VERSION = 1;
const DEFAULT_SESSION_TITLE = '新会话';
const SESSION_INDEX_WRITE_RETRY_MS = [25, 75, 150];
let sessionIndexWriteChain = Promise.resolve();
let legacyImportDone = false;

function isRetryableWindowsRenameError(error) {
  const code = String(error?.code || '').toUpperCase();
  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES';
}

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function createSessionId() {
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const rand = Math.random().toString(36).slice(2, 8);
  return `${ts}-${rand}`;
}

function sanitizeToolCall(tc, index) {
  const id = String(tc?.id || `tc-${index + 1}`);
  const fnName = String(tc?.function?.name || tc?.name || '').trim();
  const fnArgsRaw = tc?.function?.arguments ?? tc?.arguments ?? '{}';
  let fnArgs = typeof fnArgsRaw === 'string' ? fnArgsRaw : JSON.stringify(fnArgsRaw);
  if (isShellToolName(fnName)) {
    try { fnArgs = JSON.stringify(storedShellInput(JSON.parse(fnArgs), tc.status)); }
    catch { fnArgs = '{}'; }
  }
  if (!fnName) return null;
  const out = {
    id,
    type: 'function',
    function: {
      name: fnName,
      arguments: fnArgs
    }
  };
  if (Number.isFinite(Number(tc?.durationMs))) out.durationMs = Number(tc.durationMs);
  if (typeof tc?.summary === 'string' && tc.summary.trim()) out.summary = redactReviewText(tc.summary.trim());
  if (typeof tc?.status === 'string' && tc.status.trim()) out.status = tc.status.trim();
  if (tc?.resultMeta && typeof tc.resultMeta === 'object' && !Array.isArray(tc.resultMeta)) {
    out.resultMeta = { ...tc.resultMeta };
  }
  const fileChange = sanitizeFileChange(tc?.fileChange);
  if (fileChange) out.fileChange = fileChange;
  if (Array.isArray(tc?.fileChanges)) {
    const fileChanges = tc.fileChanges.map(sanitizeFileChange).filter(Boolean);
    if (fileChanges.length > 0) out.fileChanges = fileChanges;
  }
  return out;
}

function sanitizeFileChange(change) {
  if (!change || typeof change !== 'object') return null;
  const filePath = String(change.path || '').trim();
  if (!filePath) return null;
  const action = String(change.action || '').trim();
  return {
    path: filePath,
    action: action === 'create' || action === 'delete' ? action : 'edit',
    linesAdded: Math.max(0, Math.round(Number(change.linesAdded || 0))),
    linesRemoved: Math.max(0, Math.round(Number(change.linesRemoved || 0))),
    changedLine: Math.max(0, Math.round(Number(change.changedLine || 0))),
    diffPreview: String(change.diffPreview || ''),
    changeSetId: String(change.changeSetId || ''),
    patchRef: String(change.patchRef || '')
  };
}

function normalizeWhitespace(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function sanitizeUsage(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const out = {};
  const copyNumber = (from, to = from) => {
    const value = Number(usage?.[from]);
    if (Number.isFinite(value)) out[to] = Math.max(0, Math.round(value));
  };
  copyNumber('inputTokens');
  copyNumber('outputTokens');
  copyNumber('totalTokens');
  copyNumber('cachedInputTokens');
  copyNumber('cacheMissInputTokens');
  copyNumber('cacheWriteInputTokens');
  copyNumber('reasoningOutputTokens');
  copyNumber('requests');
  if (['reported', 'unreported', 'partial'].includes(usage?.cacheUsageStatus)) {
    out.cacheUsageStatus = usage.cacheUsageStatus;
  }
  if (Array.isArray(usage.raw) && usage.raw.length > 0) {
    out.raw = usage.raw.filter((item) => item && typeof item === 'object').map((item) => ({ ...item }));
  } else if (usage.raw && typeof usage.raw === 'object') {
    out.raw = [{ ...usage.raw }];
  }
  const timing = sanitizeTiming(usage.timing);
  if (timing) out.timing = timing;
  return Object.keys(out).length ? out : null;
}

function stripMarkdown(value) {
  return normalizeWhitespace(value)
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^[#>*\-\d.\s]+/g, '')
    .trim();
}

function formatSkillOnlyTitle(skillTitles = [], skillNames = []) {
  const labels = (skillTitles.length ? skillTitles : skillNames)
    .map((value) => normalizeWhitespace(value))
    .filter(Boolean);
  if (!labels.length) return '';
  const hasCjk = labels.some((label) => /[\u3400-\u9fff]/u.test(label));
  if (hasCjk) return `使用「${labels.join('、')}」技能`;
  return `Use ${labels.join(' + ')} ${labels.length > 1 ? 'skills' : 'skill'}`;
}

export function resolveTitleUserText(source = {}) {
  const message = source?.role ? source : null;
  const content = stripInternalTitleContext(
    message?.content ?? source?.content ?? source?.text ?? '',
  );
  const modelContent = typeof (message?.model_content ?? source?.model_content ?? source?.modelText) === 'string'
    ? stripInternalTitleContext(message?.model_content ?? source?.model_content ?? source?.modelText)
    : '';
  const skillTransport = content.match(/^skill:\[([^\]]+)\]$/i);
  const transportSkillNames = skillTransport?.[1]
    ?.split(',')
    .map((name) => name.trim())
    .filter(Boolean) || [];
  const skillPromptTitles = modelContent
    ? [...modelContent.matchAll(/^#\s+(.+)$/gm)]
        .map((match) => normalizeWhitespace(match[1]))
        .filter(Boolean)
    : [];

  if (modelContent) {
    if (/^\[Explicit skill composition\]\n\n/.test(modelContent)) {
      const userTask = modelContent.match(/(?:^|\n)\[User task\]\n([\s\S]+)$/);
      const task = userTask?.[1]?.trim() || '';
      const generatedTask =
        'Begin the selected skill workflow. If required information is missing, ask the user for it.';
      if (task && task !== generatedTask) return task;
      const composedSkillNames = [...modelContent.matchAll(/\[Executing skill: \/([^\]\s]+)\]/g)]
        .map((match) => match[1])
        .filter(Boolean);
      const names = composedSkillNames.length ? composedSkillNames : transportSkillNames;
      const skillOnlyTitle = formatSkillOnlyTitle([...new Set(skillPromptTitles)], names);
      if (skillOnlyTitle) return skillOnlyTitle;
    }

    const isSkillPrompt = /^\[Executing skill: \/[^\]\s]+\]\n\n/.test(modelContent);
    if (isSkillPrompt) {
      const currentQuestion = modelContent.match(/\nCurrent question:\n([\s\S]+)$/);
      if (currentQuestion?.[1]?.trim()) return currentQuestion[1].trim();
      const userTask = modelContent.match(/(?:^|\n)\[User task\]\n([\s\S]+?)(?:\n\n\[|$)/);
      if (userTask?.[1]?.trim()) return userTask[1].trim();
      const skillOnlyTitle = formatSkillOnlyTitle([...new Set(skillPromptTitles)], transportSkillNames);
      if (skillOnlyTitle) return skillOnlyTitle;
    }
  }

  const slashMatch = content.match(/^\/([A-Za-z0-9][A-Za-z0-9_.-]*)(?:\s+([\s\S]+))?$/);
  if (slashMatch?.[2]?.trim()) return slashMatch[2].trim();
  if (transportSkillNames.length) return formatSkillOnlyTitle([], transportSkillNames);

  return content;
}

export function deriveSessionTitle(messages = []) {
  const firstUser = Array.isArray(messages)
    ? messages.find((msg) => msg?.role === 'user' && msg?.model_context !== true && normalizeWhitespace(msg?.content))
    : null;
  const text = stripMarkdown(resolveTitleUserText(firstUser || {}));
  if (!text) return `💬 ${DEFAULT_SESSION_TITLE}`;
  const title = text.length > 48 ? `${text.slice(0, 45).trimEnd()}...` : text;
  return ensureSessionTitleEmoji(title);
}

export function resolveLatestTitleExchange(messages = []) {
  const list = Array.isArray(messages) ? messages : [];
  for (let assistantIndex = list.length - 1; assistantIndex >= 0; assistantIndex--) {
    const assistant = list[assistantIndex];
    if (assistant?.role !== 'assistant') continue;
    const assistantText = Array.isArray(assistant.content)
      ? assistant.content.map((part) => part?.text || '').join('')
      : String(assistant.content || '');
    if (!assistantText.trim()) continue;
    for (let userIndex = assistantIndex - 1; userIndex >= 0; userIndex--) {
      const user = list[userIndex];
      if (user?.role !== 'user' || user?.model_context === true) continue;
      const userText = resolveTitleUserText(user);
      if (userText) return { userText, assistantText: assistantText.trim() };
    }
  }
  return null;
}

function sanitizeMessage(msg) {
  const role = String(msg?.role || '').trim();
  if (!ALLOWED_ROLES.has(role)) return null;
  const content =
    typeof msg?.content === 'string' || Array.isArray(msg?.content) ? msg.content : String(msg?.content || '');

  const out = {
    role,
    content: role === 'user' ? stripStoredMemoryBlocks(content) : content
  };

  if (role === 'assistant' && typeof msg.task_reconciliation?.id === 'string') {
    const todos = normalizeTodos(msg.task_reconciliation.todos);
    if (todos.length) out.task_reconciliation = { id: msg.task_reconciliation.id, todos };
  }
  if (typeof msg?.model_content === 'string' && msg.model_content) {
    out.model_content = role === 'user' ? stripStoredMemoryBlocks(msg.model_content) : msg.model_content;
  }
  if (msg?.model_content_scope === 'current_turn') out.model_content_scope = 'current_turn';
  if (Array.isArray(msg?.model_images) && msg.model_images.length > 0) {
    out.model_images = msg.model_images
      .filter((image) => image && typeof image === 'object' && typeof image.data === 'string' && image.data)
      .map((image) => ({
        mime: String(image.mime || 'image/jpeg'),
        data: image.data,
      }));
  }
  if (msg?.compaction?.kind === 'summary') out.compaction = { kind: 'summary' };
  if (Number.isInteger(msg?.compact_source_index) && msg.compact_source_index >= 0) {
    out.compact_source_index = msg.compact_source_index;
  }
  if (msg?.model_context === true) out.model_context = true;
  if (typeof msg?.model_context_source === 'string' && msg.model_context_source.trim()) {
    out.model_context_source = msg.model_context_source.trim();
  }
  if (typeof msg?.model_context_reason === 'string' && msg.model_context_reason.trim()) {
    out.model_context_reason = msg.model_context_reason.trim();
  }
  if (msg?.model_visible === false) out.model_visible = false;
  if (msg?.local_only === true) out.local_only = true;
  if (Array.isArray(msg?.selected_skill_names)) {
    out.selected_skill_names = [...new Set(msg.selected_skill_names.map((name) => String(name || '').trim()).filter(Boolean))];
  }
  if (Array.isArray(msg?.skill_badges)) {
    out.skill_badges = msg.skill_badges.filter((badge) => badge && typeof badge.name === 'string' && badge.name.trim())
      .map((badge) => ({ name: badge.name.trim(), status: String(badge.status || 'selected') }));
  }
  if (typeof msg?.response_status === 'string' && msg.response_status.trim()) {
    out.response_status = msg.response_status.trim();
  }
  if (typeof msg?.retry_prompt === 'string' && msg.retry_prompt.trim()) {
    out.retry_prompt = msg.retry_prompt;
  }
  if (msg?.memoryInject && typeof msg.memoryInject === 'object' && !Array.isArray(msg.memoryInject)) {
    out.memoryInject = { ...msg.memoryInject };
  }
  if (msg?.tool_call_id) out.tool_call_id = String(msg.tool_call_id);
  if (Number.isFinite(Number(msg?.tool_duration_ms))) out.tool_duration_ms = Number(msg.tool_duration_ms);
  if (typeof msg?.tool_summary === 'string' && msg.tool_summary.trim()) out.tool_summary = redactReviewText(msg.tool_summary.trim());
  if (typeof msg?.tool_status === 'string' && msg.tool_status.trim()) out.tool_status = msg.tool_status.trim();
  const permission = msg?.tool_permission;
  if (['rule', 'policy', 'model', 'human', 'guard', 'hook', 'no_review'].includes(permission?.source)) {
    out.tool_permission = {
      source: permission.source,
      reason: /^[a-z_]{1,40}$/.test(permission.reason || '') ? permission.reason : '',
      executed: permission.executed === true,
    };
  }
  if (msg?.tool_result_meta && typeof msg.tool_result_meta === 'object' && !Array.isArray(msg.tool_result_meta)) {
    out.tool_result_meta = { ...msg.tool_result_meta };
  }
  const toolFileChange = sanitizeFileChange(msg?.tool_file_change);
  if (toolFileChange) out.tool_file_change = toolFileChange;
  if (Array.isArray(msg?.tool_file_changes)) {
    const toolFileChanges = msg.tool_file_changes.map(sanitizeFileChange).filter(Boolean);
    if (toolFileChanges.length > 0) out.tool_file_changes = toolFileChanges;
  }
  if (typeof msg?.name === 'string' && msg.name.trim()) out.name = msg.name.trim();
  if (typeof msg?.at === 'string' && msg.at.trim()) out.at = msg.at;
  if (typeof msg?.reasoning_content === 'string' && msg.reasoning_content) {
    out.reasoning_content = msg.reasoning_content;
  }
  if (typeof msg?.reasoning_started_at === 'string' && msg.reasoning_started_at.trim()) {
    out.reasoning_started_at = msg.reasoning_started_at;
  }
  if (typeof msg?.reasoning_ended_at === 'string' && msg.reasoning_ended_at.trim()) {
    out.reasoning_ended_at = msg.reasoning_ended_at;
  }
  if (Number.isFinite(Number(msg?.reasoning_duration_ms))) {
    out.reasoning_duration_ms = Math.max(0, Math.round(Number(msg.reasoning_duration_ms)));
  }
  if (Array.isArray(msg?.reasoning_details) && msg.reasoning_details.length > 0) {
    out.reasoning_details = msg.reasoning_details
      .filter((detail) => detail && typeof detail === 'object')
      .map((detail) => ({ ...detail }));
  }
  if (msg?.role === 'assistant' && Array.isArray(msg.anthropic_content)) {
    out.anthropic_content = msg.anthropic_content
      .filter((block) => block && typeof block === 'object')
      .map((block) => {
        if (block.type !== 'tool_use' || !isShellToolName(block.name)) return { ...block };
        const call = msg.tool_calls?.find((item) => item.id === block.id);
        return { ...block, input: storedShellInput(block.input, call?.status) };
      });
  }

  if (Array.isArray(msg?.tool_calls)) {
    const toolCalls = msg.tool_calls.map(sanitizeToolCall).filter(Boolean);
    if (toolCalls.length > 0) out.tool_calls = toolCalls;
  }
  if (Array.isArray(msg?.file_changes)) {
    const fileChanges = msg.file_changes.map(sanitizeFileChange).filter(Boolean);
    if (fileChanges.length > 0) out.file_changes = fileChanges;
  }
  const usage = sanitizeUsage(msg?.usage);
  if (usage) out.usage = usage;
  if (msg.role === 'assistant' && msg.context_parts) {
    const parts = {};
    for (const key of ['history', 'results', 'system', 'memory', 'schemas']) {
      const count = msg.context_parts[key];
      if (Number.isSafeInteger(count) && count >= 0) parts[key] = count;
    }
    if (Object.keys(parts).length) out.context_parts = parts;
  }

  if (typeof msg?.plan_goal === 'string' && msg.plan_goal.trim()) {
    out.plan_goal = msg.plan_goal.trim();
  }
  if (typeof msg?.plan_file === 'string' && msg.plan_file.trim()) {
    out.plan_file = msg.plan_file.trim();
  }

  if (Array.isArray(msg?.plan_transcript)) {
    out.plan_transcript = msg.plan_transcript
      .filter((entry) => entry && typeof entry === 'object')
      .map((entry) => {
        const { usage, ...rest } = entry;
        const cleanUsage = sanitizeUsage(usage);
        return {
          ...rest,
          ...(cleanUsage ? { usage: cleanUsage } : {}),
          segments: Array.isArray(entry.segments) ? entry.segments : []
        };
      });
  }

  return out;
}

function sanitizeSession(session, fallbackId = '') {
  const id = String(session?.id || fallbackId || '').trim();
  if (!id) throw new Error('Session id is required');
  const now = new Date().toISOString();
  const createdAt = String(session?.createdAt || now);
  const updatedAt = String(session?.updatedAt || now);
  const messages = Array.isArray(session?.messages) ? session.messages.map(sanitizeMessage).filter(Boolean) : [];
  const compactView = Array.isArray(session?.compact?.view)
    ? session.compact.view.map(sanitizeMessage).filter(Boolean)
    : [];

  const out = {
    id,
    createdAt,
    updatedAt,
    title: normalizeWhitespace(session?.title) || deriveSessionTitle(messages),
    messages
  };

  if (typeof session?.projectDir === 'string' && session.projectDir.trim()) {
    out.projectDir = session.projectDir.trim();
  }
  if (session?.model) out.model = String(session.model);
  if (session?.mode) out.mode = String(session.mode);
  if (typeof session?.usageParent?.sessionId === 'string' && Number.isFinite(Date.parse(session.usageParent.through))) {
    out.usageParent = { sessionId: session.usageParent.sessionId, through: session.usageParent.through };
  }
  const legacySpecState = session?.planState?.status === 'pending_spec_approval'
    ? normalizeSpecState(session.planState)
    : null;
  const normalizedPlan = session?.planState?.status === 'pending_spec_approval'
    ? null
    : normalizePlanState(session?.planState);
  if (normalizedPlan) out.planState = normalizedPlan;
  const normalizedSpec = normalizeSpecState(session?.specState) || legacySpecState;
  if (normalizedSpec) out.specState = normalizedSpec;

  const todos = normalizeTodos(session?.todos);
  if (todos.length > 0) out.todos = todos;

  if (compactView.length > 0) {
    out.compact = {
      view: compactView,
      timestamp: typeof session?.compact?.timestamp === 'string' && session.compact.timestamp.trim()
        ? session.compact.timestamp
        : now
    };
    if (Number.isFinite(Number(session?.compact?.boundaryIndex))) {
      out.compact.boundaryIndex = Number(session.compact.boundaryIndex);
    }
    if (typeof session?.compact?.mode === 'string' && session.compact.mode.trim()) {
      out.compact.mode = session.compact.mode.trim();
    }
    if (typeof session.compact.duringTurn === 'boolean') out.compact.duringTurn = session.compact.duringTurn;
    for (const key of ['estimatedTokens', 'estimatedAt', 'tokensSaved']) {
      if (Number.isFinite(session.compact[key])) out.compact[key] = session.compact[key];
    }
  }

  if (typeof session?.lastSystemPrompt === 'string' && session.lastSystemPrompt) {
    out.lastSystemPrompt = session.lastSystemPrompt;
  }
  if (typeof session?.memoryBootstrapSnapshot === 'string') {
    out.memoryBootstrapSnapshot = session.memoryBootstrapSnapshot;
  }
  if (session?.memoryCoreFrozen && Array.isArray(session.memoryCoreFrozen.facts)) {
    out.memoryCoreFrozen = {
      facts: session.memoryCoreFrozen.facts.map((fact) => ({ factId: String(fact.factId), vid: Number(fact.vid) })),
      digest: String(session.memoryCoreFrozen.digest || '')
    };
  }
  if (Array.isArray(session?.activatedToolNames)) {
    out.activatedToolNames = [...new Set(
      session.activatedToolNames.map((name) => String(name || '').trim()).filter(Boolean),
    )];
  }
  if (session?.promptRequestSnapshot && typeof session.promptRequestSnapshot === 'object') {
    const snapshot = session.promptRequestSnapshot;
    const messageHashes = Array.isArray(snapshot.messageHashes)
      ? snapshot.messageHashes.map((hash) => String(hash || '')).filter(Boolean)
      : [];
    out.promptRequestSnapshot = {
      promptRevision: Math.max(1, Math.round(Number(snapshot.promptRevision || 1))),
      systemHash: String(snapshot.systemHash || ''),
      toolsHash: String(snapshot.toolsHash || ''),
      toolCount: Math.max(0, Math.round(Number(snapshot.toolCount || 0))),
      messageHashes,
    };
  }

  const crew = normalizeCrewState(session?.crew);
  if (crew) out.crew = crew;

  return out;
}

function sessionPathById(sessionId, ext = SESSION_JSONL_EXT) {
  return path.join(getSessionsDir(), `${sessionId}${ext}`);
}

function sessionIndexPath() {
  return path.join(getSessionsDir(), SESSION_INDEX_FILE);
}

function isSafeSessionId(sessionId) {
  return /^[A-Za-z0-9_.-]+$/.test(String(sessionId || ''));
}

function sessionIdFromFileName(fileName) {
  if (fileName.endsWith(SESSION_JSONL_EXT)) return fileName.slice(0, -SESSION_JSONL_EXT.length);
  if (fileName.endsWith(SESSION_LEGACY_EXT)) return fileName.slice(0, -SESSION_LEGACY_EXT.length);
  return '';
}

async function listSessionFiles() {
  const dir = getSessionsDir();
  await fs.mkdir(dir, { recursive: true });
  const entries = await fs.readdir(dir, { withFileTypes: true });
  return entries
    .filter((e) => e.isFile() && (e.name.endsWith(SESSION_JSONL_EXT) || e.name.endsWith(SESSION_LEGACY_EXT)))
    .map((e) => path.join(dir, e.name));
}

async function listSessionFileMeta() {
  const files = await listSessionFiles();
  const meta = [];
  for (const file of files) {
    try {
      const stat = await fs.stat(file);
      meta.push({
        name: path.basename(file),
        size: stat.size,
        mtimeMs: Math.trunc(stat.mtimeMs)
      });
    } catch {
      continue;
    }
  }
  meta.sort((a, b) => a.name.localeCompare(b.name));
  return meta;
}

function sameSessionFileMeta(a = [], b = []) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i]?.name !== b[i]?.name) return false;
    if (Number(a[i]?.size || 0) !== Number(b[i]?.size || 0)) return false;
    if (Number(a[i]?.mtimeMs || 0) !== Number(b[i]?.mtimeMs || 0)) return false;
  }
  return true;
}

function summarizeParsedSession(parsed, filePath) {
  const id = parsed.id || sessionIdFromFileName(path.basename(filePath));
  const updatedAt = parsed.updatedAt || parsed.createdAt || '';
  const latestMessage = Array.isArray(parsed.messages) ? parsed.messages.at(-1) : null;
  const preview = latestMessage?.content ? String(latestMessage.content).replace(/\s+/g, ' ').slice(0, 80) : '';
  const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
  return {
    id,
    title: normalizeWhitespace(parsed.title) || deriveSessionTitle(messages),
    updatedAt,
    messageCount: Array.isArray(parsed.messages) ? parsed.messages.length : 0,
    preview,
    projectDir: typeof parsed.projectDir === 'string' ? parsed.projectDir : '',
    model: typeof parsed.model === 'string' ? parsed.model : '',
    mode: typeof parsed.mode === 'string' ? parsed.mode : ''
  };
}

async function tryReadJson(filePath) {
  const raw = await fs.readFile(filePath, 'utf8');
  return JSON.parse(raw);
}

async function readSessionIndex() {
  try {
    const index = await tryReadJson(sessionIndexPath());
    if (index?.version !== SESSION_INDEX_VERSION || !Array.isArray(index?.sessions) || !Array.isArray(index?.files)) {
      return null;
    }
    return index;
  } catch {
    return null;
  }
}

async function writeSessionIndex(index) {
  sessionIndexWriteChain = sessionIndexWriteChain.then(async () => {
    const dir = getSessionsDir();
    await fs.mkdir(dir, { recursive: true });
    const filePath = sessionIndexPath();
    const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    const payload = {
      version: SESSION_INDEX_VERSION,
      updatedAt: new Date().toISOString(),
      files: Array.isArray(index?.files) ? index.files : [],
      sessions: Array.isArray(index?.sessions) ? index.sessions : []
    };
    const content = `${JSON.stringify(payload)}\n`;
    await fs.writeFile(tempPath, content, 'utf8');
    let lastError = null;
    for (let i = 0; i <= SESSION_INDEX_WRITE_RETRY_MS.length; i += 1) {
      try {
        await fs.rename(tempPath, filePath);
        return;
      } catch (error) {
        lastError = error;
        if (!isRetryableWindowsRenameError(error)) break;
        if (i >= SESSION_INDEX_WRITE_RETRY_MS.length) break;
        await sleep(SESSION_INDEX_WRITE_RETRY_MS[i]);
      }
    }
    if (isRetryableWindowsRenameError(lastError)) {
      await fs.writeFile(filePath, content, 'utf8');
      await fs.unlink(tempPath).catch(() => {});
      return;
    }
    await fs.unlink(tempPath).catch(() => {});
    throw lastError;
  });
  await sessionIndexWriteChain;
}

async function removeSessionIndexEntry(sessionId, removedFileNames = []) {
  try {
    const id = String(sessionId || '').trim();
    const removed = new Set(removedFileNames.map((name) => String(name || '').trim()).filter(Boolean));
    const index = await readSessionIndex();
    if (!index) return false;
    const files = Array.isArray(index.files)
      ? index.files.filter((entry) => !removed.has(String(entry?.name || '')))
      : [];
    const sessions = Array.isArray(index.sessions)
      ? index.sessions.filter((entry) => String(entry?.id || '').trim() !== id)
      : [];
    await writeSessionIndex({ files, sessions });
    return true;
  } catch {
    return false;
  }
}

async function rebuildSessionIndex(fileMeta = null) {
  const files = await listSessionFiles();
  const sessionsById = new Map();
  for (const file of files) {
    try {
      const parsed = file.endsWith(SESSION_JSONL_EXT) ? await loadLatestJsonlObject(file) : await tryReadJson(file);
      const summary = summarizeParsedSession(parsed, file);
      if (!summary.id) continue;
      const existing = sessionsById.get(summary.id);
      if (!existing || String(summary.updatedAt) > String(existing.updatedAt)) {
        sessionsById.set(summary.id, summary);
      }
    } catch {
      continue;
    }
  }

  const sessions = Array.from(sessionsById.values());
  sessions.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const filesMeta = fileMeta || await listSessionFileMeta();
  const index = { files: filesMeta, sessions };
  await writeSessionIndex(index);
  return { ...index, version: SESSION_INDEX_VERSION };
}

async function getSessionIndex() {
  const fileMeta = await listSessionFileMeta();
  const index = await readSessionIndex();
  if (index && sameSessionFileMeta(index.files, fileMeta)) return index;
  return rebuildSessionIndex(fileMeta);
}

async function upsertSessionIndexEntry(session, filePath) {
  try {
    const summary = summarizeParsedSession(session, filePath);
    if (!summary.id) return;
    const stat = await fs.stat(filePath);
    const fileEntry = {
      name: path.basename(filePath),
      size: stat.size,
      mtimeMs: Math.trunc(stat.mtimeMs)
    };
    const index = await readSessionIndex();
    const files = Array.isArray(index?.files) ? index.files.filter((entry) => entry?.name !== fileEntry.name) : [];
    files.push(fileEntry);
    files.sort((a, b) => a.name.localeCompare(b.name));
    const sessions = Array.isArray(index?.sessions) ? index.sessions.filter((entry) => entry?.id !== summary.id) : [];
    sessions.push(summary);
    sessions.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    await writeSessionIndex({ files, sessions });
  } catch {
    // Index updates are an optimization; session data remains authoritative.
  }
}

async function loadLatestJsonlObject(filePath) {
  return await readLastJsonlLine(filePath);
}

async function readLastJsonlLine(filePath) {
  const CHUNK = 2 * 1024 * 1024; // 2 MB
  const stat = await fs.stat(filePath);
  if (stat.size === 0) throw new Error(`Empty JSONL file: ${filePath}`);

  let tail = '';
  let offset = stat.size;

  while (offset > 0) {
    const readSize = Math.min(CHUNK, offset);
    offset -= readSize;
    const handle = await fs.open(filePath, 'r');
    let chunk;
    try {
      const buf = Buffer.alloc(readSize);
      await handle.read(buf, 0, readSize, offset);
      chunk = buf.toString('utf8');
    } finally {
      await handle.close();
    }
    tail = chunk + tail;
    const lines = tail.split('\n');
    // Search from the end for a valid JSON line (skip the first line if we
    // haven't read from the beginning — it may be a partial line fragment).
    const startIdx = offset > 0 ? 1 : 0;
    for (let i = lines.length - 1; i >= startIdx; i -= 1) {
      const trimmed = lines[i].trim();
      if (!trimmed) continue;
      try {
        return JSON.parse(trimmed);
      } catch {
        continue;
      }
    }
  }
  throw new Error(`No valid JSONL record found: ${filePath}`);
}

async function loadSessionPayload(sessionId) {
  const jsonlPath = sessionPathById(sessionId, SESSION_JSONL_EXT);
  let jsonlError = null;
  try {
    return await loadLatestJsonlObject(jsonlPath);
  } catch (error) {
    if (error?.code !== 'ENOENT') jsonlError = error;
  }
  const legacyPath = sessionPathById(sessionId, SESSION_LEGACY_EXT);
  try {
    return await tryReadJson(legacyPath);
  } catch (error) {
    if (jsonlError) throw jsonlError;
    throw error;
  }
}

async function archiveMigratedSessionFiles(sessionId) {
  const backupDir = path.join(getSessionsDir(), 'legacy-backup');
  await fs.mkdir(backupDir, { recursive: true });
  for (const ext of [SESSION_JSONL_EXT, SESSION_LEGACY_EXT]) {
    const source = sessionPathById(sessionId, ext);
    const target = path.join(backupDir, `${sessionId}${ext}`);
    try {
      await fs.rename(source, target);
    } catch (error) {
      if (error?.code !== 'ENOENT' && error?.code !== 'EEXIST') throw error;
    }
  }
}

async function hasLegacySessionFiles() {
  try {
    const entries = await fs.readdir(getSessionsDir());
    return entries.some((name) =>
      name.endsWith(SESSION_JSONL_EXT) || name.endsWith(SESSION_LEGACY_EXT)
    );
  } catch {
    return false;
  }
}

async function importLegacySessions() {
  if (legacyImportDone) {
    // Cheap re-check: if a new legacy file appeared, drop the flag and rescan.
    if (!await hasLegacySessionFiles()) return;
    legacyImportDone = false;
  }
  const files = await listSessionFiles();
  const imported = new Set();
  for (const file of files) {
    const id = sessionIdFromFileName(path.basename(file));
    if (!id || imported.has(id) || loadSessionFromSqlite(id)) continue;
    try {
      const parsed = await loadSessionPayload(id);
      saveSessionToSqlite(sanitizeSession(parsed, id));
      imported.add(id);
      await archiveMigratedSessionFiles(id);
    } catch {
      // Leave unreadable legacy files untouched for manual recovery.
    }
  }
  // Nothing left to import: either the dir is empty or every found file was
  // migrated+archived this scan. The cheap readdir re-check above protects us
  // if a new legacy file shows up later.
  if (files.length === 0 || imported.size === files.length) legacyImportDone = true;
}

export async function createSession(projectDir = process.cwd()) {
  const sessionId = createSessionId();
  let resolvedProjectDir = String(projectDir || process.cwd()).trim() || process.cwd();
  try {
    resolvedProjectDir = path.resolve(resolvedProjectDir);
  } catch {
    // Keep the trimmed string if resolve fails.
  }
  const payload = {
    id: sessionId,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    title: DEFAULT_SESSION_TITLE,
    projectDir: resolvedProjectDir,
    messages: []
  };
  saveSessionToSqlite(payload);
  return payload;
}

function cloneSessionMessages(messages = []) {
  return (Array.isArray(messages) ? messages : []).map((message) => ({ ...message }));
}

/** Copy completed history into a new session so a manual stop can continue without appending under the aborted turn. */
export async function createContinuationSession(source, { messages = [], compactView = null } = {}) {
  const created = await createSession(source?.projectDir);
  if (source?.id) created.usageParent = { sessionId: source.id, through: created.createdAt };
  created.messages = cloneSessionMessages(messages);
  if (typeof source?.title === 'string' && source.title.trim()) created.title = source.title;
  if (source?.model) created.model = source.model;
  if (source?.mode) created.mode = source.mode;
  if (Array.isArray(source?.todos) && source.todos.length) created.todos = source.todos;
  if (source?.planState) created.planState = source.planState;
  if (source?.specState) created.specState = source.specState;
  if (typeof source?.lastSystemPrompt === 'string' && source.lastSystemPrompt) {
    created.lastSystemPrompt = source.lastSystemPrompt;
  }
  if (typeof source?.memoryBootstrapSnapshot === 'string') {
    created.memoryBootstrapSnapshot = source.memoryBootstrapSnapshot;
  }
  if (source?.memoryCoreFrozen && Array.isArray(source.memoryCoreFrozen.facts)) {
    created.memoryCoreFrozen = { facts: source.memoryCoreFrozen.facts.map((fact) => ({ ...fact })), digest: source.memoryCoreFrozen.digest || '' };
  }
  if (Array.isArray(source?.activatedToolNames)) {
    created.activatedToolNames = [...source.activatedToolNames];
  }
  if (source?.promptRequestSnapshot && typeof source.promptRequestSnapshot === 'object') {
    created.promptRequestSnapshot = {
      ...source.promptRequestSnapshot,
      messageHashes: Array.isArray(source.promptRequestSnapshot.messageHashes)
        ? [...source.promptRequestSnapshot.messageHashes]
        : [],
    };
  }
  const crew = normalizeCrewState(source?.crew);
  if (crew) created.crew = crew;
  if (Array.isArray(compactView) && compactView.length) {
    created.compact = {
      ...(source?.compact && typeof source.compact === 'object' ? source.compact : {}),
      view: cloneSessionMessages(compactView),
      timestamp: new Date().toISOString()
    };
  }
  await saveSession(created);
  return created;
}

export async function loadSession(sessionId) {
  const stored = loadSessionFromSqlite(sessionId);
  if (stored) return sanitizeSession(stored, sessionId);
  const parsed = sanitizeSession(await loadSessionPayload(sessionId), sessionId);
  saveSessionToSqlite(parsed);
  await archiveMigratedSessionFiles(sessionId);
  return parsed;
}

export async function saveSession(session, { preserveUpdatedAt = '' } = {}) {
  const originals = Array.isArray(session?.messages) ? session.messages : [];
  const writeFrom = sessionMessageWriteStart(session?.id, originals);
  const normalized = sanitizeSession(session);
  normalized.updatedAt = String(preserveUpdatedAt || '').trim() || new Date().toISOString();
  saveSessionToSqlite(normalized, { writeFrom });
  rememberSessionMessageRefs(session.id, originals);
}

export async function resolveSession(sessionId) {
  if (sessionId) {
    return loadSession(sessionId);
  }
  return createSession();
}

/** Feishu sessions are left out unless `includeFeishu` is set. */
export async function listSessions(limit = 30, { includeEmpty = false, includeFeishu = false } = {}) {
  await importLegacySessions();
  return listSessionsFromSqlite(limit, { includeEmpty, includeFeishu });
}

export async function deleteSession(sessionId) {
  const id = String(sessionId || '').trim();
  if (!id || !isSafeSessionId(id)) {
    throw new Error('Invalid session id');
  }

  const targets = new Set();
  const fallbackTargets = [
    sessionPathById(id, SESSION_JSONL_EXT),
    sessionPathById(id, SESSION_LEGACY_EXT)
  ];
  for (const file of fallbackTargets) targets.add(file);

  let removed = deleteSessionFromSqlite(id) ? 1 : 0;
  const removedFileNames = [];
  for (const file of targets) {
    try {
      await fs.unlink(file);
      removed += 1;
      removedFileNames.push(path.basename(file));
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }

  if (removed === 0) {
    const files = await listSessionFiles();
    for (const file of files) {
      try {
        const parsed = file.endsWith(SESSION_JSONL_EXT) ? await loadLatestJsonlObject(file) : await tryReadJson(file);
        if (String(parsed?.id || '').trim() === id) targets.add(file);
      } catch {}
    }
    for (const file of targets) {
      try {
        await fs.unlink(file);
        removed += 1;
        removedFileNames.push(path.basename(file));
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
      }
    }
  }

  return { removed };
}

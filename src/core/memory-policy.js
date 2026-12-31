const SECRET_PATTERNS = [
  /\b(api[_-]?key|token|secret|password|passwd|bearer)\b/i,
  /\b(database_url|aws_secret_access_key|aws_access_key_id|openai_api_key|github_token|github_pat|slack_bot_token)\b\s*[:=]\s*\S+/i,
  /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^/\s:@]+:[^@\s]+@/i,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bghp_[a-z0-9]{20,}\b/i,
  /\bgithub_pat_[a-z0-9_]{20,}\b/i,
  /\bglpat-[a-z0-9_-]{20,}\b/i,
  /\bsk-[a-z0-9]{8,}\b/i,
  /-----BEGIN [A-Z ]+PRIVATE KEY-----/i
];
const SECRET_VALUE_PATTERNS = SECRET_PATTERNS.slice(1, -1)
  .map((pattern) => new RegExp(pattern.source, `${pattern.flags}g`));

/** Persistent memory scopes (single taxonomy for tools, store, dream, UI). */
export const MEMORY_SCOPES = Object.freeze(['user', 'global', 'project']);

/**
 * Four broad kinds — enough for routing/lifecycle, details live in content.
 * - preference: user tastes, interests, habits, interaction style
 * - convention: durable project/tool workflows and rules
 * - lesson: corrections and reusable learnings from failures/wins
 * - note: other durable facts that do not fit above
 */
export const MEMORY_KINDS = Object.freeze(['preference', 'convention', 'lesson', 'note']);

/** Orthogonal knowledge family — not a scope. */
export const MEMORY_FAMILIES = Object.freeze(['personal', 'repo', 'coding', 'procedure']);

const USER_PROFILE_KINDS = new Set(['preference']);

/** Map legacy fine-grained kinds onto the four buckets. */
const KIND_ALIASES = Object.freeze({
  interest: 'preference',
  habit: 'preference',
  hobby: 'preference',
  likes: 'preference',
  style: 'preference',
  workflow: 'convention',
  pattern: 'convention',
  decision: 'convention',
  architecture: 'convention',
  win: 'lesson',
  correction: 'lesson',
  failure: 'lesson',
  gap: 'lesson',
  observation: 'note',
  module: 'note'
});

export function normalizeMemoryText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

/**
 * Pre-segment text for FTS indexing/querying (design §7).
 * Uses Intl.Segmenter("zh", word) so CJK runs become space-separated words
 * the unicode61 tokenizer can index; falls back to the raw text when unavailable.
 */
export function segmentSearchText(value) {
  const text = normalizeMemoryText(value);
  if (!text) return '';
  if (typeof Intl === 'undefined' || typeof Intl.Segmenter !== 'function') return text;
  try {
    const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
    return Array.from(segmenter.segment(text), (segment) => segment.segment.trim())
      .filter(Boolean)
      .join(' ');
  } catch {
    return text;
  }
}

export function isSensitiveMemoryContent(value) {
  const text = normalizeMemoryText(value);
  if (!text) return false;
  return SECRET_PATTERNS.some((pattern) => pattern.test(text));
}

/** Replace secret values (not bare keywords) so text can be kept or sent on without them. */
export function redactSecretValues(value) {
  let text = String(value ?? '');
  text = text.replace(/-----BEGIN ([A-Z ]*PRIVATE KEY)-----[\s\S]*?(?:-----END \1-----|$)/gi, '[REDACTED]');
  text = text.replace(/(\b(?:[a-z0-9]+[_-])*(?:api[_-]?key|access[_-]?token|token|client[_-]?secret|secret|password|passwd)["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\x60[^\x60]*\x60|[^\s"'\x60,;}&]+)/gi, '$1[REDACTED]');
  text = text.replace(/(\bBearer\s+)[a-z0-9._~+\/=-]+/gi, '$1[REDACTED]');
  for (const pattern of SECRET_VALUE_PATTERNS) {
    text = text.replace(pattern, '[REDACTED]');
  }
  return text;
}

export function assertSafeMemoryContent(value) {
  if (isSensitiveMemoryContent(value)) {
    throw new Error('Refusing to store sensitive or secret-like memory content');
  }
}

export function summarizeMemoryContent(value, maxChars = 72) {
  const text = normalizeMemoryText(value);
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 3))}...`;
}

/**
 * Deterministic tool-error classification (design §22). Classification is for
 * correlation / recall / metrics / dedup — never stored as memory by itself.
 */
export function classifyToolError(error) {
  const text = String(error || '');
  if (/command not found|exit 127|is not recognized as an internal or external command|not recognized as a cmdlet/i.test(text)) return 'command_not_found';
  if (/permission denied|EACCES|operation not permitted|not permitted/i.test(text)) return 'permission_denied';
  if (/ENOENT|no such file|file not found|cannot find module/i.test(text)) return 'file_not_found';
  if (/invalid argument|bad argument|unrecognized option|unknown option|invalid option/i.test(text)) return 'invalid_arguments';
  if (/cannot find package|no such package|missing dependency|dependency .*not found|ERR_MODULE_NOT_FOUND/i.test(text)) return 'dependency_missing';
  if (/build fail|compilation failed|failed to compile|compile error/i.test(text)) return 'build_failure';
  if (/test fail|assertion|failing test|failed test|tests? fail/i.test(text)) return 'test_failure';
  if (/timeout|timed out|ETIMEDOUT/i.test(text)) return 'timeout';
  if (/ECONNREFUSED|ECONNRESET|ENOTFOUND|network|socket|connection refused|connection reset/i.test(text)) return 'network_failure';
  if (/outside the workspace|workspace escape|path .*outside|not within the workspace/i.test(text)) return 'workspace_escape';
  if (/policy|blocked by policy|denied by policy|not allowed|sandbox/i.test(text)) return 'policy_blocked';
  return 'unknown';
}

/**
 * Skip failure recall for signals that can't produce a reusable lesson
 * (design §63): user cancels, policy blocks, transient network, rate limits,
 * and obvious malformed args.
 */
export function shouldSkipFailureRecall(error) {
  const text = String(error || '');
  return /user cancelled|cancelled by user|aborted by user|^cancelled$|^canceled$/i.test(text)
    || /rate limit|429|too many requests/i.test(text)
    || /policy|blocked by policy|denied by policy|not allowed/i.test(text)
    || /ECONNRESET|ECONNABORTED|connection reset|connection aborted/i.test(text)
    || /invalid argument|bad argument|unrecognized option|malformed/i.test(text);
}

/**
 * True when a successful command execution is a deterministic verification
 * signal (test / build / lint / typecheck) — design §20.
 */
export function isVerificationCommand(command) {
  const text = String(command || '');
  if (!text) return false;
  return /(^|[\s/&;])(npm|pnpm|yarn|npx)( run)? (test|build|lint|typecheck)\b/i.test(text)
    || /(^|[\s/&;])(tsc|eslint|pytest|vitest|jest|mocha|cargo test|go test|node --test)(\s|$)/i.test(text)
    || /\b(test|build|lint|typecheck|check)\b/i.test(text);
}

/**
 * Normalize persistent / inbox scope. Legacy aliases: repo|thread → project.
 */
export function normalizeMemoryScope(value, { fallback = 'project' } = {}) {
  const scope = String(value || '').trim().toLowerCase();
  if (scope === 'repo' || scope === 'thread') return 'project';
  if (MEMORY_SCOPES.includes(scope)) return scope;
  return fallback;
}

export function normalizeMemoryKind(value, fallback = 'note') {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw) return fallback;
  const aliased = KIND_ALIASES[raw] || raw;
  if (MEMORY_KINDS.includes(aliased)) return aliased;
  return fallback;
}

export function normalizeMemoryFamily(value, fallback = 'repo') {
  const options = fallback && typeof fallback === 'object' ? fallback : { fallback };
  const resolvedFallback = options.fallback === undefined ? 'repo' : options.fallback;
  const family = String(value || '').trim().toLowerCase();
  if (MEMORY_FAMILIES.includes(family)) return family;
  return resolvedFallback;
}

const PROCEDURE_PATTERN =
  /(?:\d+\.\s+\S|步骤\s*\d|must run|after changing|然后(?:运行|执行)|修改.+后必须|regression tests?|workflow)/i;

export function inferMemoryFamily({ family, scope, kind, content = '', summary = '' } = {}) {
  const explicit = normalizeMemoryFamily(family, { fallback: '' });
  if (explicit) return explicit;
  const normalizedKind = normalizeMemoryKind(kind, 'note');
  const normalizedScope = normalizeMemoryScope(scope, { fallback: 'project' });
  if (normalizedKind === 'preference' || normalizedScope === 'user') return 'personal';
  if (normalizedKind === 'lesson') return 'coding';
  const blob = `${summary} ${content}`;
  if (normalizedKind === 'convention' && PROCEDURE_PATTERN.test(blob)) return 'procedure';
  if (normalizedScope === 'project') return 'repo';
  if (normalizedKind === 'convention') return 'procedure';
  return 'coding';
}

/** Infer scope when the model omits it: preference → user, else project. */
export function inferMemoryScope({ scope, kind } = {}) {
  const explicit = String(scope || '').trim();
  if (explicit) return normalizeMemoryScope(explicit, { fallback: 'project' });
  const normalizedKind = normalizeMemoryKind(kind, 'note');
  if (USER_PROFILE_KINDS.has(normalizedKind)) return 'user';
  return 'project';
}

export function chooseMemoryLifecycle(kind) {
  const value = normalizeMemoryKind(kind, 'note');
  if (value === 'preference') return 'longterm';
  return 'operational';
}

export function nextUtilityFromCounts(successCount = 0, failureCount = 0) {
  return Math.max(0, Math.min(1, 0.5 + 0.08 * Number(successCount || 0) - 0.12 * Number(failureCount || 0)));
}

export function nextLifecycleFromCounts({
  lifecycle = 'operational',
  successCount = 0,
  failureCount = 0,
  confirmationCount = 0,
  pinned = false,
  kind = ''
} = {}) {
  const current = String(lifecycle || 'operational');
  if (current === 'archived') return 'archived';
  const success = Number(successCount || 0);
  const failure = Number(failureCount || 0);
  if (failure >= 2 && failure >= success) return 'archived';
  if (pinned === true || normalizeMemoryKind(kind, '') === 'preference' || Number(confirmationCount || 0) >= 3) {
    return 'longterm';
  }
  return current || 'operational';
}

export function isUserProfileKind(kind) {
  return USER_PROFILE_KINDS.has(normalizeMemoryKind(kind, ''));
}

const PROJECT_HINT_PATTERN =
  /(?:本项目|这个项目|当前项目|项目记忆|这个仓库|当前仓库|\brepo\b|\brepository\b|\bproject\b)/i;

const GLOBAL_HINT_PATTERN =
  /(?:跨项目|所有项目|任何项目|通用规则|全局规则|系统环境|操作系统|\bwindows\b|\bpowershell\b|\bwsl\b|\bbash\b|\blinux\b|\bmacos\b)/i;

// Evaluate direct requests only. Quoted examples, questions and opt-outs
// must not authorize a mutation, even when they name the exact tool.
function memoryRequestClauses(text) {
  const value = String(text || '')
    .replace(/```[\s\S]*?(?:```|$)|^\s*>.*$/gm, ' ')
    .replace(/`(save_memory|forget_memory)`/gi, '$1')
    .replace(/`[^`\n]*`|“[^”]*”|「[^」]*」|"[^"\n]*"|'[^'\n]*'/g, ' ');
  if (/[?？]|(?:吗|么|呢)[。！\s]*$/.test(value)) return [];
  const clauses = value.split(/[，,。；;！!\n]/).map(part => part.trim()
    .replace(/^(?:你\s*)?(?:请你|请|帮我|给我|麻烦你|麻烦|直接|务必|长期|帮忙|我想让你|\s)*/u, '')
    .replace(/^please\s+/i, '')).filter(Boolean);
  if (clauses.some(part => MEMORY_OPTOUT.test(part) || MEMORY_EXAMPLE.test(part))) return [];
  return clauses;
}

const MEMORY_EXAMPLE = /^(?:翻译|举例|复述|转述|改写|解释|引用|示例|举个例子|translate\b|paraphrase\b|rephrase\b|quote\b|example\b)|(?:把|将).{0,80}(?:翻译|改写)成/i;
const MEMORY_OPTOUT = /(?:不要|别|勿|不用|无需|禁止|不需要|暂时不|先不|不能|不允许).{0,30}(?:记住|记下|记忆|保存|忘掉|忘记|删除|移除|清除|save_memory|forget_memory)|\b(?:do not|don['’]t|never|no need to)\b.{0,35}\b(?:remember|save|store|write|forget|delete|remove|save_memory|forget_memory)\b/i;
const MEMORY_QUESTION = /(?:如何|怎么|是否|为什么|哪些|参数是|什么参数|会发生什么|有什么|需要什么|能否|可不可以|有没有|怎样)|\b(?:how|what|which|why|whether)\b/i;

const MEMORY_WRITE_PATTERNS = [
  /^(?:(?:把|将)[^。！？!?]{1,80}?)?(?:记住|记下来|记一下)(?!了|吗|的|过)/,
  /^(?:(?:把|将).{1,80}?)?(?:写入|写到|写进|写|保存到|保存进|保存为|存入|存到|存进|记到|记录到|记录进)(?:你的|自己的|项目|持久|长期|本地|内置|用户)*记忆/,
  /^(?:调用|用|使用)\s*save_memory\b/i,
  /^(?:调用|用|使用).{0,24}记忆工具.{0,60}(?:保存|写入|记住|记下来|存一下)/,
  /^(?:以后|今后|后续)(?:都|请|不要|别)/,
  /^(?:(?:always\s+)?remember\b|from now on\b|(?:save|store|write|record)\b.{0,70}\b(?:to|in|into)\s+(?:(?:your|project|persistent|long.term)\s+)*memory\b|(?:call|use|invoke)\s+save_memory\b)/i,
];

const MEMORY_DELETE_PATTERNS = [
  /^(?:忘记|忘掉)(?!了|吗|的|过|密码).+/,
  /^(?:删除|删掉|移除|清除|清空).{0,60}(?:记忆|m_[a-z0-9-]+)(?:吧|。|\s)*$/i,
  /^(?:把|将).{0,80}(?:记忆(?:中|里)?(?:的.{1,40})?|m_[a-z0-9-]+)(?:删除|删掉|移除|清除|清空)(?:吧)?$/i,
  /^(?:把|将).{1,80}(?:忘记|忘掉)(?:吧)?$/,
  /^(?:调用|用|使用)\s*forget_memory\b|^(?:use|call|invoke)\s+forget_memory\b/i,
  /^forget\s+(?!it\b|about it\b|password\b)\S+/i,
  /^(?:delete|remove|erase|clear)\b.{0,60}\b(?:memor(?:y|ies)|m_[a-z0-9-]+)(?:\s+(?:about|of|that)\s+.+)?\.?$/i,
];

export function isForgetMemoryRequest(text) {
  return memoryRequestClauses(text).some(part => !MEMORY_QUESTION.test(part)
    && MEMORY_DELETE_PATTERNS.some(pattern => pattern.test(part)));
}

const PREFERENCE_PATTERN =
  /(?:我偏好|我的偏好|我喜欢|我爱|我爱好|我习惯|感兴趣|兴趣是|平时喜欢|我更喜欢|我讨厌|我不喜欢|我受不了|i prefer|my preference|i like|i love|i enjoy|i'?m into|i am into|my hobby|hobbies|favorite|favourite|i hate|i dislike)/i;

const PERSONAL_FACT_PATTERN =
  /(?:我叫|我的名字|我是(?:一名|一个)?|我住在|我的职业|我的身份|my name is|i am an?\b|i live in|my role is)/i;

const LESSON_PATTERN =
  /(?:经验|教训|根因|原因是|解决办法|解决方法|修复方法|避免踩坑|失败是因为|报错是因为|不支持|不能直接|lesson|root cause|workaround|failed because|error occurs because|does not support|doesn't support)/i;

const CURRENT_TASK_PATTERN =
  /(?:这次|本次|当前任务|这个任务|先不要|暂时不要|目前不要|for this task|this time|for now)/i;

/**
 * High-intent user utterances that should be saved via save_memory by the model
 * (not auto-written by the runtime). Also used to keep these out of the soft
 * dream inbox capture path.
 * Returns null when the text is not a clear preference / interest / remember directive.
 */
export function classifyDirectMemoryPrompt(text) {
  const value = normalizeMemoryText(text);
  if (!value) return null;

  const clauses = memoryRequestClauses(text);
  if (!clauses.length) return null;
  const isExplicitMemory = clauses.some(part => !MEMORY_QUESTION.test(part)
    && MEMORY_WRITE_PATTERNS.some(pattern => pattern.test(part)));
  const isPreference = value.length >= 6 && clauses.some(part =>
    isExplicitMemory ? PREFERENCE_PATTERN.test(part) : part.search(PREFERENCE_PATTERN) === 0);
  const isPersonalFact = PERSONAL_FACT_PATTERN.test(value);
  const isLesson = LESSON_PATTERN.test(value);
  if (!isExplicitMemory && !isPreference) return null;
  if (CURRENT_TASK_PATTERN.test(value) && !isExplicitMemory) return null;

  const scope = PROJECT_HINT_PATTERN.test(value)
    ? 'project'
    : GLOBAL_HINT_PATTERN.test(value)
      ? 'global'
      : 'user';

  const kind = isPreference
    ? 'preference'
    : isLesson
      ? 'lesson'
      : isPersonalFact
        ? 'note'
        : scope === 'user'
          ? 'note'
          : 'convention';

  return {
    scope,
    kind,
    content: value
  };
}

/** Softer task prompts worth staging in inbox for dream (not direct durable write). */
export function shouldAutoCaptureUserPrompt(text) {
  const value = normalizeMemoryText(text);
  if (value.length < 12) return false;
  if (classifyDirectMemoryPrompt(value)) return false;
  return /\b(add|build|fix|implement|change|update|refactor|test|debug|remember|capture|continue|review)\b|实现|增加|添加|修复|修改|更新|重构|测试|调试|记住|继续|检查|沉淀|捕获/i.test(
    value
  );
}

/**
 * Classify a user utterance onto the memory decision graph.
 * Returns { leaf: 'save_memory'|'dream_inbox'|'ignore', scope?, kind?, content? }.
 */
export function classifyMemoryRoute(text) {
  const direct = classifyDirectMemoryPrompt(text);
  if (direct) return { leaf: 'save_memory', ...direct };
  if (shouldAutoCaptureUserPrompt(text)) return { leaf: 'dream_inbox' };
  return { leaf: 'ignore' };
}

/**
 * Decision graph for LLM + maintainers: when to save_memory vs dream inbox vs ignore.
 * Mirrors classifyDirectMemoryPrompt / shouldAutoCaptureUserPrompt / dream keep-discard.
 */
export function buildMemoryDecisionGraphBlock() {
  return [
    'Memory / Dream route graph (pick ONE leaf; never store secrets):',
    '',
    '  signal / fact',
    '     │',
    '     ├─ secret, token, password, credential? ──► ignore (never store)',
    '     │',
    '     ├─ one-off / "这次|本次|for now" / transient error / brainstorm only?',
    '     │     yes ──► ignore',
    '     │',
    '     ├─ lasting preference or explicit "请记住|remember that|from now on" request?',
    '     │     yes ──► save_memory NOW (durable; available next turn)',
    '     │              ├─ taste / habit / interest ──► scope=user kind=preference',
    '     │              ├─ this-repo rule / workflow ──► scope=project kind=convention',
    '     │              ├─ cross-project env / tool fact ──► scope=global kind=convention|lesson',
    '     │              └─ reusable correction / root cause ──► kind=lesson (+ fitting scope)',
    '     │',
    '     ├─ verified reusable lesson discovered during coding?',
    '     │     yes ──► semantic coding memory_gate may save; otherwise leave for Dream review',
    '     │',
    '     ├─ soft task signal (implement/fix/review) without explicit remember?',
    '     │     yes ──► leave for Dream inbox / session-review (nominate only; NOT durable yet)',
    '     │',
    '     └─ otherwise ──► ignore',
    '',
    'Dream path (inbox → durable):',
    '  inbox item ──► grounded durable insight?',
    '     no  ──► discard (raw tool noise, exit 127, policy blocks, proposed/brainstormed)',
    '     yes ──► keep → promote into user|project|global with preference|convention|lesson|note',
    '',
    'Do not call dream_consolidate mid-task unless the user asks for memory maintenance.',
    'Do not duplicate an equivalent fact already listed under Persistent Memory.'
  ].join('\n');
}

/** Dream-only subgraph for inbox evaluators / session reviewers (no save_memory leaf). */
export function buildDreamPromotionGraphBlock() {
  return [
    'Dream promotion graph (inbox → durable only; never invent save_memory here):',
    '  inbox / nomination',
    '     │',
    '     ├─ secret / one-off / transient / brainstorm / unverified? ──► discard',
    '     ├─ raw tool noise (exit 127, command not found, policy block)? ──► discard',
    '     ├─ session-review with durable_score<5 or unaccepted? ──► discard',
    '     └─ grounded reusable insight ──► keep → user|project|global + preference|convention|lesson|note'
  ].join('\n');
}

/** Turn hint when classifyMemoryRoute hits save_memory; empty otherwise. */
export function buildMemoryRouteHintBlock(route = null) {
  if (!route || route.leaf !== 'save_memory') return '';
  // SQLite tool schema supports project/user and the new category names.
  const scope = route.scope === 'project' ? 'project' : 'user';
  const kind = { convention: 'decision', lesson: 'experience', note: 'domain' }[route.kind] || 'preference';
  // A bare 'save the previous rule' does not determine its scope. Let the
  // SQLite admission layer choose rather than forcing project facts into user.
  const scopeArg = scope === 'project' || route.scope === 'global' || kind === 'preference'
    ? `scope="${scope}", ` : '';
  return [
    'Memory route hint for this turn (heuristic; override if the utterance is not durable):',
    `- Suggested leaf: save_memory(${scopeArg}kind="${kind}").`,
    '- Call save_memory directly with a concise durable statement; do not use a file or a different memory service as a substitute.',
    '- Skip if an equivalent fact is already present in Persistent Memory.'
  ].join('\n');
}

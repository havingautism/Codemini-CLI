import pLimit from 'p-limit';
import { normalizeToolArguments } from './tool-schemas.js';
import { formatToolDisplayName } from './tool-display.js';
import { looksLikeTruncatedJson } from './provider/completion-status.js';
import { createToolRegistry, ToolArgumentsError } from './tool-registry.js';
import { isShellToolName } from './shell-tool-name.js';

const LARGE_PAYLOAD_TOOLS = new Set([
  'create', 'write', 'edit', 'apply_patch', 'run', 'Bash', 'Powershell',
  'create_plan', 'run_subagent', 'fork_task', 'update_plan',
  'tasks', 'request_user_input', 'save_memory',
]);

function normalizeToolName(name) {
  return String(name || '').trim();
}

// A write cut off by the output limit fails the same way when the model
// resends the same payload (seen with DeepSeek: three identical 8192-token
// writes in a row). Remember each truncated write and refuse a retry to the
// same path that is still at least this share of the cut-off size.
const WHOLE_FILE_WRITE_TOOLS = new Set(['write', 'create']);
export const TRUNCATED_WRITE_RETRY_RATIO = 0.8;

function rawArgumentPath(raw) {
  const match = String(raw || '').match(/"(?:file_path|path)"\s*:\s*"((?:[^"\\]|\\.)*)"/);
  if (!match) return '';
  try {
    return JSON.parse(`"${match[1]}"`);
  } catch {
    return match[1];
  }
}

function comparablePath(value) {
  return String(value || '').trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
}

function samePath(a, b) {
  const left = comparablePath(a);
  const right = comparablePath(b);
  if (!left || !right) return false;
  return left === right || left.endsWith(`/${right}`) || right.endsWith(`/${left}`);
}

// opencode v1.4.9 packages/opencode/src/session/processor.ts:24,305-330:
// the same tool with identical input three times in a row is a doom loop.
export const DOOM_LOOP_THRESHOLD = 3;

function stableArgs(value) {
  if (Array.isArray(value)) return value.map(stableArgs);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const key of Object.keys(value).sort()) {
    if (key.startsWith('_')) continue;
    out[key] = stableArgs(value[key]);
  }
  return out;
}

export function toolCallSignature(toolName, args) {
  return `${normalizeToolName(toolName)}:${JSON.stringify(stableArgs(args ?? {}))}`;
}

export function buildDoomLoopResult(toolName, repeats) {
  const name = normalizeToolName(toolName) || 'tool';
  return {
    error: `Repeated identical ${name} call was not executed`,
    code: 'DOOM_LOOP',
    reason: `You called ${name} ${repeats} times in a row with identical arguments, so the result will not change.`,
    suggestion: 'do not repeat this call; change the arguments, try a different approach, or stop and report what is blocking you',
  };
}

export function buildTruncatedWriteRetryResult(toolName, { path, truncatedChars, retryChars }) {
  return {
    error: `Repeated truncated ${normalizeToolName(toolName) || 'write'} to ${path} was not executed`,
    code: 'TRUNCATED_WRITE_RETRY',
    reason: `Your previous ${normalizeToolName(toolName) || 'write'} to this path was cut off by the output token limit after ${truncatedChars} characters of arguments. This call is about as large (${retryChars} characters) and would be cut off again.`,
    suggestion: 'write a short skeleton of the file first (well under half that size), then add the remaining parts with several edit calls, or split the content into several smaller files',
  };
}

function safeJsonParse(raw) {
  if (!raw || typeof raw !== 'string') return {};
  try {
    return JSON.parse(raw);
  } catch (error) {
    return {
      _raw: String(raw),
      _invalid_json: true,
      _parseError: error.message,
    };
  }
}

function formatArgumentIssues(error) {
  return error.issues.map((issue) => {
    const issuePath = Array.isArray(issue?.path) && issue.path.length > 0
      ? ` at ${issue.path.join('.')}`
      : '';
    return `${String(issue?.message || 'invalid value')}${issuePath}`;
  });
}

function suggestionForInvalidToolArgs(toolName, { truncated = false } = {}) {
  const name = normalizeToolName(toolName) || 'tool';
  if (truncated) {
    if (isShellToolName(name)) return 'write a script file in small chunks, then run a short command such as powershell -File path.ps1';
    if (name === 'apply_patch' || name === 'edit') return 'apply smaller hunks across multiple tool calls';
    if (name === 'create' || name === 'write') return 'write a short skeleton first, then fill it with multiple edit calls';
    if (LARGE_PAYLOAD_TOOLS.has(name)) return 'split the payload across multiple smaller tool calls';
    return 'retry with compact JSON arguments';
  }
  if (isShellToolName(name)) return 'create/edit a script file, then run a short command';
  if (name === 'create' || name === 'write') return 'write a short skeleton first, then fill it with multiple edit calls';
  if (LARGE_PAYLOAD_TOOLS.has(name)) return 'keep arguments compact; move large text into files via smaller writes/edits';
  return 'fix JSON escaping and keep arguments compact';
}

export function buildInvalidToolArgumentsResult(toolName, args = {}) {
  if (args?._truncated_retry) return { ...args._truncated_retry };
  const parseError = String(args?._parseError || '').trim();
  const name = normalizeToolName(toolName) || 'tool';
  const schemaIssues = Array.isArray(args?._schemaIssues)
    ? args._schemaIssues.map((issue) => String(issue || '').trim()).filter(Boolean)
    : [];
  if (args?._invalid_schema === true) {
    return {
      error: `Invalid arguments for ${name}`,
      reason: schemaIssues.length > 0
        ? `Tool arguments did not match the declared schema: ${schemaIssues.join('; ')}`
        : 'Tool arguments did not match the declared schema.',
      suggestion: 'provide every required field with the declared value type',
    };
  }

  const truncated = args?._truncated === true || looksLikeTruncatedJson(parseError, args?._raw);
  const suggestion = suggestionForInvalidToolArgs(name, { truncated });
  if (truncated) {
    const writeHint = name === 'write' || name === 'create'
      ? ' The model output was cut off before the tool JSON finished. Do not retry the same payload: a resend of about the same size to this path will be refused. Write a short skeleton first, then fill it with multiple edits.'
      : LARGE_PAYLOAD_TOOLS.has(name)
      ? ' The model output was cut off before the tool JSON finished. Do not retry the same giant payload. Use smaller calls.'
      : ' The model output was cut off before the tool JSON finished. Retry with smaller arguments.';
    return {
      error: `Truncated tool arguments for ${name}`,
      reason: (parseError
        ? `Tool call JSON was incomplete (likely max output tokens): ${parseError}`
        : 'Tool call JSON was incomplete (likely max output tokens).') + writeHint,
      truncated: true,
      suggestion,
      raw: String(args?._raw || ''),
    };
  }

  const hint = isShellToolName(name)
    ? ` Do not embed large scripts or file contents in ${name} arguments. Write a file first (create/edit), then run a short command such as \`powershell -File path.ps1\`.`
    : LARGE_PAYLOAD_TOOLS.has(name)
      ? ' Keep this tool\'s arguments compact. Prefer multiple smaller calls over one huge JSON payload.'
      : ' Retry with valid, compact JSON arguments.';
  return {
    error: `Invalid JSON arguments for ${name}`,
    reason: (parseError
      ? `Tool arguments could not be parsed as JSON: ${parseError}`
      : 'Tool arguments could not be parsed as JSON') + hint,
    suggestion,
    raw: String(args?._raw || ''),
  };
}

function resolveMaxParallelCalls(value) {
  const parsed = Number(value ?? 10);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 10;
}

async function mapWithConcurrencyLimit(items, limit, worker) {
  return pLimit(Math.max(1, limit)).map(items, worker);
}

export class ToolRuntime {
  constructor({
    registry,
    maxParallelCalls = 10,
    activeDeferredNames = [],
    onSchemasActivated = null,
  }) {
    this._registry = registry;
    this._maxParallelCalls = resolveMaxParallelCalls(maxParallelCalls);
    this._activeDefinitions = registry.definitions();
    this._activeNames = new Set(
      this._activeDefinitions.map((tool) => normalizeToolName(tool?.function?.name)).filter(Boolean),
    );
    this._onSchemasActivated = typeof onSchemasActivated === 'function'
      ? onSchemasActivated
      : null;
    this._restoreSchemas(activeDeferredNames);
    this._legacyHandlerOnly = this._activeNames.size === 0;
    this._truncatedWrites = [];
    this._recentSignatures = [];
  }

  // Number of consecutive identical calls ending with this one.
  _trackRepeat(toolName, args) {
    const invalid = !args || args._invalid_json || args._invalid_schema || args._truncated_retry;
    this._invalidSeq = (this._invalidSeq || 0) + 1;
    const signature = invalid ? `invalid:${this._invalidSeq}` : toolCallSignature(toolName, args);
    this._recentSignatures.push(signature);
    if (this._recentSignatures.length > DOOM_LOOP_THRESHOLD) this._recentSignatures.shift();
    if (invalid) return 1;
    let count = 0;
    for (let i = this._recentSignatures.length - 1; i >= 0 && this._recentSignatures[i] === signature; i -= 1) count += 1;
    return count;
  }

  /** Forget repeat history, e.g. after the user allows a repeated call. */
  resetRepeatTracking() {
    this._recentSignatures = [];
  }

  // Records truncated whole-file writes and blocks a near-identical resend.
  _guardTruncatedWrite(toolName, args) {
    if (!WHOLE_FILE_WRITE_TOOLS.has(toolName) || !args || typeof args !== 'object') return args;
    if (args._truncated === true) {
      const raw = String(args._raw || '');
      const path = rawArgumentPath(raw);
      if (path) this._truncatedWrites.push({ toolName, path, chars: raw.length });
      return args;
    }
    if (args._invalid_json || args._invalid_schema) return args;
    const path = args.file_path || args.path;
    const index = this._truncatedWrites.findIndex((entry) => samePath(entry.path, path));
    if (index < 0) return args;
    const previous = this._truncatedWrites[index];
    const retryChars = JSON.stringify(args).length;
    if (retryChars >= previous.chars * TRUNCATED_WRITE_RETRY_RATIO) {
      return {
        _truncated_retry: buildTruncatedWriteRetryResult(toolName, {
          path: String(path),
          truncatedChars: previous.chars,
          retryChars,
        }),
      };
    }
    this._truncatedWrites.splice(index, 1);
    return args;
  }

  _restoreSchemas(names = []) {
    for (const rawName of Array.isArray(names) ? names : []) {
      const name = normalizeToolName(rawName);
      const spec = this._registry.get(name);
      if (!name || spec?.exposure !== 'deferred' || this._activeNames.has(name)) continue;
      this._activeNames.add(name);
      this._activeDefinitions.push(spec.definition);
    }
  }

  definitions() {
    return [...this._activeDefinitions];
  }

  beginModelResponse(toolCalls, { completionTruncated = false } = {}) {
    const visibleNames = new Set(
      this._legacyHandlerOnly ? this._registry.availableNames() : this._activeNames,
    );
    const calls = toolCalls.map((call) => {
      const toolName = normalizeToolName(call?.name);
      let args;
      try {
        if (call?.argumentsComplete === false) {
          args = {
            _raw: String(call.arguments || ''),
            _invalid_json: true,
            _parseError: 'Tool argument stream ended before its completion event',
            _truncated: true,
          };
        } else {
          args = normalizeToolArguments(toolName, safeJsonParse(call?.arguments), call?.arguments);
          const invalid = this.invalidArguments(toolName, args);
          if (!args?._invalid_json && invalid) args = invalid;
        }
      } catch (error) {
        args = {
          _invalid_json: true,
          _raw: String(call?.arguments || ''),
          _parseError: error?.message || 'Failed to normalize tool arguments',
          _truncated: call?.argumentsComplete === false
            || completionTruncated
            || looksLikeTruncatedJson(error?.message, call?.arguments),
        };
      }
      if (args?._invalid_json) {
        args._truncated = args._truncated === true
          || completionTruncated
          || looksLikeTruncatedJson(args._parseError, args._raw);
      }
      args = this._guardTruncatedWrite(toolName, args);
      const repeatCount = this._trackRepeat(toolName, args);
      return {
        call,
        args,
        toolName,
        repeatCount,
        isDoomLoop: repeatCount >= DOOM_LOOP_THRESHOLD,
        displayName: formatToolDisplayName(toolName, args, { displayLabels: this._registry.displayLabels() }),
        isParallelSafe: this._registry.isConcurrencySafe(toolName, args),
        isModelVisible: visibleNames.has(toolName),
      };
    });
    return { calls, visibleNames: [...visibleNames] };
  }

  invalidArguments(name, args) {
    try {
      this._registry.validateArguments(name, args);
      return null;
    } catch (error) {
      if (!(error instanceof ToolArgumentsError)) throw error;
      return { _invalid_schema: true, _schemaIssues: formatArgumentIssues(error) };
    }
  }

  has(name) {
    return typeof this._registry.getHandler(name) === 'function';
  }

  displayName(name, args) {
    return formatToolDisplayName(name, args, { displayLabels: this._registry.displayLabels() });
  }

  async prepareApproval(name, args) {
    const prepare = this._registry.getHandler(name)?.prepareApproval;
    return typeof prepare === 'function' ? prepare(args) : undefined;
  }

  execute(name, args, context = {}) {
    return this._registry.execute(name, args, context);
  }

  format(name, result, args) {
    return this._registry.format(name, result, args);
  }

  activateSchemas(schemas = []) {
    const activated = [];
    for (const schema of Array.isArray(schemas) ? schemas : []) {
      const name = normalizeToolName(schema?.function?.name);
      const spec = this._registry.get(name);
      if (!name || spec?.exposure !== 'deferred' || this._activeNames.has(name)) continue;
      this._activeNames.add(name);
      this._activeDefinitions.push(spec.definition);
      activated.push(spec.definition);
    }
    if (activated.length) this._onSchemasActivated?.(activated);
    return activated;
  }

  async executeOrdered(calls, { canRunConcurrently, execute }) {
    const results = [];
    let parallelBatch = [];
    const flush = async () => {
      if (parallelBatch.length === 0) return;
      results.push(...await mapWithConcurrencyLimit(parallelBatch, this._maxParallelCalls, execute));
      parallelBatch = [];
    };
    for (const call of calls) {
      if (call.isParallelSafe && canRunConcurrently(call)) {
        parallelBatch.push(call);
        continue;
      }
      await flush();
      results.push(await execute(call));
    }
    await flush();
    return results;
  }
}

export function createToolRuntime({
  toolRegistry,
  definitions,
  handlers,
  formatters,
  deferredDefinitions,
  displayLabels,
  metadata,
  maxParallelCalls,
  activeDeferredNames,
  onSchemasActivated,
} = {}) {
  const registry = toolRegistry || createToolRegistry({
    definitions,
    handlers,
    formatters,
    deferredDefinitions,
    displayLabels,
    metadata,
  });
  return new ToolRuntime({ registry, maxParallelCalls, activeDeferredNames, onSchemasActivated });
}

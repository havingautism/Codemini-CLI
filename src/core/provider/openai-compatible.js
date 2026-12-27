import { normalizeMaxOutputTokens } from './output-limit.js';
import { fetchWithRetry, gatewayHttpError } from './fetch-with-retry.js';
import {
  modelUsesFixedKimiSampling,
  resolveOpenAICompatibleReasoning
} from './reasoning-effort.js';
import { isCompletionTruncated, normalizeFinishReason } from './completion-status.js';
import { stringifyGatewayJson } from './json-body.js';
import { iterateSseJsonEvents } from '../sse.js';
import { normalizeModelUsage } from '../model-usage.js';
import { gatewaySessionHeaders } from './gateway-session-headers.js';
import { VERSION } from '../version.js';

function extractTextContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part?.type === 'text') return part.text || '';
        return '';
      })
      .join('');
  }
  return '';
}

function extractReasoningContent(payload) {
  if (typeof payload === 'string') return payload;
  if (Array.isArray(payload)) {
    return payload
      .map((part) => {
        if (part?.type === 'reasoning') return part.text || '';
        if (part?.type === 'reasoning_content') return part.text || part.reasoning_content || '';
        return '';
      })
      .join('');
  }
  return '';
}

function emptyToolCall(index) {
  return {
    index,
    id: '',
    name: '',
    arguments: ''
  };
}

function createHeaders(apiKey) {
  return {
    'content-type': 'application/json',
    'user-agent': `codemini/${VERSION}`,
    authorization: `Bearer ${apiKey}`
  };
}

function buildChatCompletionsUrl(baseUrl) {
  return `${String(baseUrl || '').replace(/\/$/, '')}/chat/completions`;
}

async function parseJsonResponse(response) {
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw gatewayHttpError('Gateway error', response, text);
  }
  return response.json();
}

function isMiniMaxModel(model) {
  return String(model || '').toLowerCase().includes('minimax');
}

function isKimiModel(model) {
  return modelUsesFixedKimiSampling(model);
}

function normalizeToolCallArguments(argumentsText) {
  const raw = typeof argumentsText === 'string' ? argumentsText : JSON.stringify(argumentsText ?? {});
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return JSON.stringify(parsed);
    }
  } catch {}
  return '{}';
}

function normalizeIncomingToolCallArguments(argumentsValue) {
  if (typeof argumentsValue === 'string') return argumentsValue;
  if (argumentsValue == null) return '{}';
  try {
    return JSON.stringify(argumentsValue);
  } catch {
    return '{}';
  }
}

function extractUsageObject(data) {
  if (!data || typeof data !== 'object') return null;
  return [
    data.usage,
    data.usage_metadata,
    data.usageMetadata,
    data.token_usage,
    data.tokenUsage,
    data.meta?.tokens,
    data.meta?.billed_units,
    data.meta?.billedUnits,
    data.response?.usage,
    data.response?.usage_metadata,
    data.response?.usageMetadata,
    data.choices?.[0]?.usage,
  ].find((candidate) => normalizeModelUsage(candidate) !== null) ?? null;
}

// Chat Completions (and most compatible gateways) only take images in user
// content, so images a tool returned (`model_images` on tool messages) follow
// the run of tool results as one user message, the way opencode lowers tool
// attachments. Built from stored history only, so the prefix stays byte-stable.
export function liftToolImages(messages) {
  const out = [];
  let pending = [];
  const flush = () => {
    if (!pending.length) return;
    out.push({
      role: 'user',
      content: [
        { type: 'text', text: `[Images returned by tool calls: ${[...new Set(pending.map((item) => item.id))].join(', ')}]` },
        ...pending.map(({ image }) => ({
          type: 'image_url',
          image_url: { url: `data:${image.mime || 'image/jpeg'};base64,${image.data}` }
        }))
      ]
    });
    pending = [];
  };
  for (const message of messages) {
    if (message?.role !== 'tool') flush();
    out.push(message);
    if (message?.role === 'tool' && Array.isArray(message.model_images)) {
      for (const image of message.model_images) {
        if (image?.data) pending.push({ id: String(message.tool_call_id || ''), image });
      }
    }
  }
  flush();
  return out;
}

// Only protocol fields go to the gateway. Session storage still keeps UI
// metadata (durationMs, summary, model_context_source, file_changes, …) so
// the UI can show it; spreading those onto the wire made the turn-2 prefix
// differ from the in-turn follow-up (toOpenAIMessages drops some of them,
// and a mid-turn attach of durationMs may not have been saved yet).
function sanitizeToolCallForGateway(toolCall) {
  return {
    id: toolCall?.id,
    type: toolCall?.type || 'function',
    function: {
      name: toolCall?.function?.name || toolCall?.name,
      arguments: normalizeToolCallArguments(toolCall?.function?.arguments ?? toolCall?.arguments)
    }
  };
}

export function sanitizeGatewayMessages(messages) {
  const source = Array.isArray(messages) ? messages : [];
  return liftToolImages(source.filter((message) => message && typeof message === 'object'))
    .map((message) => {
      if (message.role === 'tool') {
        return {
          role: 'tool',
          content: message.content,
          tool_call_id: message.tool_call_id
        };
      }
      const wireMessage = {
        role: message.role,
        content: message.content
      };
      if (typeof message.reasoning_content === 'string' && message.reasoning_content) {
        wireMessage.reasoning_content = message.reasoning_content;
      }
      // DeepSeek / OpenRouter need the structured list to keep a stable prefix.
      if (Array.isArray(message.reasoning_details) && message.reasoning_details.length > 0
        && !Array.isArray(message.anthropic_content)) {
        wireMessage.reasoning_details = message.reasoning_details;
      }
      if (Array.isArray(message.tool_calls) && message.tool_calls.length > 0) {
        wireMessage.tool_calls = message.tool_calls.map(sanitizeToolCallForGateway);
      }
      return wireMessage;
    });
}

function buildAssistantMessage({ text = '', toolCalls = [], content, reasoningContent = '', reasoningDetails = [] }) {
  const assistantMessage = {
    role: 'assistant',
    content: content ?? text
  };
  if (reasoningContent) {
    assistantMessage.reasoning_content = reasoningContent;
  }
  if (Array.isArray(reasoningDetails) && reasoningDetails.length) {
    assistantMessage.reasoning_details = reasoningDetails;
  }
  if (Array.isArray(toolCalls) && toolCalls.length > 0) {
    assistantMessage.tool_calls = toolCalls.map((tc) => ({
      id: tc.id,
      type: 'function',
      function: {
        name: tc.name,
        arguments: tc.arguments || '{}'
      }
    }));
  }
  return assistantMessage;
}

function appendReasoningDetails(blocks, deltas) {
  if (!Array.isArray(deltas)) return;
  for (const [position, detail] of deltas.entries()) {
    if (!detail || typeof detail !== 'object') continue;
    const key = detail.index ?? detail.id ?? `${detail.type}:${position}`;
    const previous = blocks.get(key) || {};
    const next = { ...previous, ...detail };
    for (const field of ['text', 'summary', 'signature', 'data']) {
      if (typeof previous[field] === 'string' && typeof detail[field] === 'string') {
        next[field] = previous[field] + detail[field];
      }
    }
    blocks.set(key, next);
  }
}

function sanitizeMiniMaxMessages(messages) {
  const source = Array.isArray(messages) ? messages : [];
  const out = [];
  let seenNonSystem = false;
  let keptLeadingSystem = false;

  for (const message of source) {
    if (!message || typeof message !== 'object') continue;
    if (message.role === 'system') {
      if (!seenNonSystem && !keptLeadingSystem) {
        out.push(message);
        keptLeadingSystem = true;
      } else {
        out.push({
          role: 'user',
          content: `[system-note]\n${extractTextContent(message.content)}`
        });
      }
      continue;
    }
    seenNonSystem = true;
    out.push(message);
  }

  return out;
}

function normalizeToolChoice(toolChoice) {
  if (!toolChoice) return 'auto';
  if (typeof toolChoice === 'string') {
    if (toolChoice === 'auto' || toolChoice === 'none' || toolChoice === 'required') return toolChoice;
    return { type: 'function', function: { name: toolChoice } };
  }
  if (toolChoice && typeof toolChoice === 'object') return toolChoice;
  return 'auto';
}

function buildPayload({ baseUrl, model, temperature, messages, tools, stream = false, toolChoice, payloadExtras, reasoningEffort, reasoningParameter, maxTokens }) {
  const endpoint = URL.parse(baseUrl);
  const sanitizedMessages = sanitizeGatewayMessages(messages);
  const payload = {
    model,
    messages: isMiniMaxModel(model) ? sanitizeMiniMaxMessages(sanitizedMessages) : sanitizedMessages
  };
  if (isKimiModel(model)) {
    // K2.x locks sampling params to server defaults by thinking mode — omit temperature.
  } else {
    payload.temperature = temperature;
  }
  const outputLimit = normalizeMaxOutputTokens(maxTokens);
  const extrasSetLimit = payloadExtras && typeof payloadExtras === 'object'
    && ('max_tokens' in payloadExtras || 'max_completion_tokens' in payloadExtras);
  if (outputLimit !== undefined && !extrasSetLimit) {
    // OpenAI's own API takes max_completion_tokens (reasoning models reject
    // max_tokens); other OpenAI-compatible gateways take max_tokens.
    const key = endpoint?.hostname === 'api.openai.com' ? 'max_completion_tokens' : 'max_tokens';
    payload[key] = outputLimit;
  }
  if (stream) {
    payload.stream = true;
    payload.stream_options = { include_usage: true };
  }
  if (Array.isArray(tools) && tools.length > 0) {
    payload.tools = tools;
    payload.tool_choice = normalizeToolChoice(toolChoice);
  }
  if (isMiniMaxModel(model)) {
    if (/^api\.minimax(?:\.io|\.cn|i\.com)$/.test(endpoint?.hostname || '')
      && /(?:^|\/)minimax-m3(?:[.-]|$)/i.test(model)) {
      payload.reasoning_split = true;
    } else {
      payload.extra_body = { reasoning_split: true };
    }
  }
  Object.assign(payload, resolveOpenAICompatibleReasoning({ baseUrl, model, effort: reasoningEffort, reasoningParameter }));
  if (payloadExtras && typeof payloadExtras === 'object') {
    Object.assign(payload, payloadExtras);
  }
  if (endpoint?.protocol === 'https:' && endpoint.hostname === 'api.deepseek.com'
    && !payload.tools && Array.isArray(payload.messages)
    && !payload.messages.some((message) => message.prefix === true)) {
    payload.messages = payload.messages.map((message) => {
      const { reasoning_content: _reasoning, ...rest } = message;
      return rest;
    });
  }
  if (endpoint?.hostname === 'openrouter.ai' && Array.isArray(payload.messages)) {
    payload.messages = payload.messages.map((message) => {
      if (!message.reasoning_details?.length) return message;
      const { reasoning_content: _reasoning, ...rest } = message;
      return rest;
    });
  }
  return payload;
}

function hasTrailingToolContext(messages) {
  const source = Array.isArray(messages) ? messages : [];
  for (let index = source.length - 1; index >= 0; index -= 1) {
    const message = source[index];
    if (!message || typeof message !== 'object') continue;
    if (message.role === 'tool') return true;
    if (message.role === 'assistant' || message.role === 'user') return false;
  }
  return false;
}

function isSuccessfulToolCompletion(finishReason) {
  // Compatible gateways may use stop (or legacy function_call) for tool calls.
  // Missing, filtered, truncated, and unknown endings cannot authorize execution.
  return ['tool_calls', 'stop', 'function_call'].includes(normalizeFinishReason(finishReason));
}

// Some compatible gateways close the stream after finish_reason without sending
// [DONE]. A successful finish_reason plus complete JSON arguments is enough.
function isCompleteJsonObjectArguments(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return true;
  try {
    const parsed = JSON.parse(text);
    return Boolean(parsed) && typeof parsed === 'object' && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

function toolArgumentsComplete(toolCallsByIndex, finishReason, streamDone) {
  if (!isSuccessfulToolCompletion(finishReason)) return false;
  if (streamDone) return true;
  return Array.from(toolCallsByIndex.values())
    .every((tc) => isCompleteJsonObjectArguments(tc.arguments || '{}'));
}

function buildFinalStreamResult(text, toolCallsByIndex, usage, messages, finishReason = '', streamDone = false) {
  // A successful finish_reason is required. Without [DONE], complete JSON
  // arguments are also required; a bare [DONE] alone proves nothing.
  const argumentsComplete = toolArgumentsComplete(toolCallsByIndex, finishReason, streamDone);
  const toolCalls = Array.from(toolCallsByIndex.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, tc], i) => ({
      id: tc.id || `tc-${i + 1}`,
      name: tc.name,
      arguments: tc.arguments || '{}',
      argumentsComplete
    }))
    .filter((tc) => tc.name);
  const normalizedText = String(text || '').trim();

  if (!normalizedText && toolCalls.length === 0) {
    if (hasTrailingToolContext(messages)) {
      return {
        text: '',
        toolCalls: [],
        usage,
        incomplete: true,
        finishReason: finishReason || ''
      };
    }
    throw new Error('Gateway stream returned empty assistant response', { cause: { code: 'MODEL_EMPTY_STREAM' } });
  }

  return {
    text,
    toolCalls,
    usage,
    incomplete: false,
    finishReason: finishReason || ''
  };
}

function stripMiniMaxThinkContent(text) {
  const input = String(text || '');
  if (!input) return '';

  let cursor = 0;
  let out = '';
  let removedThink = false;

  while (cursor < input.length) {
    const openIdx = input.indexOf('<think>', cursor);
    const closeIdx = input.indexOf('</think>', cursor);

    if (openIdx === -1 && closeIdx === -1) {
      out += input.slice(cursor);
      break;
    }

    if (closeIdx !== -1 && (openIdx === -1 || closeIdx < openIdx)) {
      removedThink = true;
      cursor = closeIdx + '</think>'.length;
      continue;
    }

    out += input.slice(cursor, openIdx);
    const closingTagIdx = input.indexOf('</think>', openIdx + '<think>'.length);
    removedThink = true;
    if (closingTagIdx === -1) {
      cursor = input.length;
      break;
    }
    cursor = closingTagIdx + '</think>'.length;
  }

  return removedThink ? out.trimStart() : out;
}

function sanitizeMiniMaxText(model, text) {
  return isMiniMaxModel(model) ? stripMiniMaxThinkContent(text) : text;
}

function nextMiniMaxVisibleChunk(state, content) {
  const rawChunk = extractTextContent(content);
  if (!rawChunk) {
    return { textDelta: '', nextState: state };
  }

  const nextRawContent = rawChunk.startsWith(state.rawContent) ? rawChunk : `${state.rawContent}${rawChunk}`;
  const nextVisibleText = stripMiniMaxThinkContent(nextRawContent);
  const textDelta = nextVisibleText.startsWith(state.visibleText)
    ? nextVisibleText.slice(state.visibleText.length)
    : nextVisibleText;

  return {
    textDelta,
    nextState: {
      rawContent: nextRawContent,
      visibleText: nextVisibleText
    }
  };
}

export async function createChatCompletion({
  baseUrl,
  apiKey,
  model,
  messages,
  temperature = 0.2,
  tools,
  toolChoice,
  payloadExtras,
  onPayloadPrepared,
  reasoningEffort,
  reasoningParameter,
  maxTokens,
  timeoutMs = 1800000,
  maxRetries = 2,
  signal: externalSignal,
}) {
  const payload = buildPayload({ baseUrl, model, temperature, messages, tools, toolChoice, payloadExtras, reasoningEffort, reasoningParameter, maxTokens });
  onPayloadPrepared?.(payload);
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = externalSignal ? AbortSignal.any([timeoutSignal, externalSignal]) : timeoutSignal;
  const response = await fetchWithRetry(buildChatCompletionsUrl(baseUrl), {
    method: 'POST',
    headers: { ...createHeaders(apiKey), ...gatewaySessionHeaders(baseUrl) },
    body: stringifyGatewayJson(payload),
    signal
  }, { maxRetries });
  const data = await parseJsonResponse(response);
  const message = data?.choices?.[0]?.message || {};
  const finishReason = String(data?.choices?.[0]?.finish_reason || '');
  const text = sanitizeMiniMaxText(model, extractTextContent(message.content));
  const reasoningContent = extractReasoningContent(message.reasoning_content ?? message.reasoning);
  const toolCalls = (message.tool_calls || []).map((tc) => ({
    id: tc.id,
    name: tc.function?.name,
    arguments: normalizeIncomingToolCallArguments(tc.function?.arguments),
    argumentsComplete: isSuccessfulToolCompletion(finishReason)
  }));
  const normalizedText = String(text || '').trim();

  if (!normalizedText && toolCalls.length === 0) {
    if (hasTrailingToolContext(messages)) {
      return {
        text: '',
        toolCalls: [],
        usage: extractUsageObject(data),
        incomplete: true
      };
    }
    const error = new Error('Gateway returned empty assistant response');
    if (isCompletionTruncated(finishReason)) error.code = 'MODEL_OUTPUT_LIMIT';
    throw error;
  }

  return {
    text,
    toolCalls,
    usage: extractUsageObject(data),
    finishReason,
    assistantMessage: buildAssistantMessage({
      text,
      toolCalls,
      content: message.content ?? text,
      reasoningContent,
      reasoningDetails: message.reasoning_details,
    })
  };
}

export async function createChatCompletionStream({
  baseUrl,
  apiKey,
  model,
  messages,
  temperature = 0.2,
  tools,
  toolChoice,
  payloadExtras,
  onPayloadPrepared,
  detectInterruptedStream = false,
  restrictStreamOptionsFallback = false,
  reasoningEffort,
  reasoningParameter,
  maxTokens,
  onTextDelta,
  onReasoningDelta,
  onToolCallDelta,
  timeoutMs = 1800000,
  maxRetries = 2,
  signal: externalSignal
}) {
  // 合并超时信号与外部中止信号，任一触发都会中止请求
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const controller = new AbortController();
  const onTimeoutAbort = () => controller.abort(
    Object.assign(new Error(`Gateway request timed out after ${timeoutMs}ms`), { code: 'MODEL_REQUEST_TIMEOUT' })
  );
  timeoutSignal.addEventListener('abort', onTimeoutAbort, { once: true });
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  const url = buildChatCompletionsUrl(baseUrl);
  const payload = buildPayload({ baseUrl, model, temperature, messages, tools, stream: true, toolChoice, payloadExtras, reasoningEffort, reasoningParameter, maxTokens });
  onPayloadPrepared?.(payload);
  const headers = { ...createHeaders(apiKey), ...gatewaySessionHeaders(baseUrl) };
  const buildRequest = (bodyPayload) => ({
    method: 'POST',
    headers,
    body: stringifyGatewayJson(bodyPayload),
    signal: controller.signal
  });
  const cleanup = () => {
    timeoutSignal.removeEventListener('abort', onTimeoutAbort);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
  };
  let response;
  try {
    response = await fetchWithRetry(url, buildRequest(payload), { maxRetries });
    if (!response.ok && payload.stream_options && (!restrictStreamOptionsFallback || [400, 422].includes(response.status))) {
      const errorText = await response.text().catch(() => '');
      if (/\b(stream_options|include_usage|unsupported|unknown|unrecognized|forbidden)\b/i.test(errorText)) {
        const fallbackPayload = { ...payload };
        delete fallbackPayload.stream_options;
        response = await fetchWithRetry(url, buildRequest(fallbackPayload), { maxRetries });
      } else {
        throw gatewayHttpError('Gateway error', response, errorText);
      }
    }
    if (!response.ok || !response.body) {
      const text = await response.text().catch(() => '');
      throw gatewayHttpError('Gateway error', response, text);
    }
  } catch (error) {
    cleanup();
    throw error;
  }
  let text = '';
  let reasoningContent = '';
  const reasoningDetails = new Map();
  const toolCallsByIndex = new Map();
  let usage = null;
  let finishReason = '';
  let streamDone = false;
  let miniMaxStreamState = { rawContent: '', visibleText: '' };

  try {
    for await (const event of iterateSseJsonEvents(response.body)) {
    if (event.done) {
      streamDone = true;
      break;
    }
    const chunk = event.data;
    // Usage frames are request snapshots and may arrive after finish_reason.
    usage = extractUsageObject(chunk) || usage;
    const choice0 = chunk?.choices?.[0] || {};
    const delta = choice0?.delta || {};
    const content = delta.content;
    const reasoningDelta = extractReasoningContent(delta.reasoning_content ?? delta.reasoning);
    appendReasoningDetails(reasoningDetails, delta.reasoning_details);
    if (reasoningDelta) {
      reasoningContent += reasoningDelta;
      if (onReasoningDelta) onReasoningDelta(reasoningDelta);
    }
    if (isMiniMaxModel(model)) {
      const next = nextMiniMaxVisibleChunk(miniMaxStreamState, content);
      miniMaxStreamState = next.nextState;
      if (next.textDelta) {
        text += next.textDelta;
        if (onTextDelta) onTextDelta(next.textDelta);
      }
    } else if (typeof content === 'string' && content.length > 0) {
      text += content;
      if (onTextDelta) onTextDelta(content);
    } else if (Array.isArray(content) && content.length > 0) {
      const chunkText = extractTextContent(content);
      if (chunkText) {
        text += chunkText;
        if (onTextDelta) onTextDelta(chunkText);
      }
    }

    const toolDeltas = Array.isArray(delta.tool_calls) ? delta.tool_calls : [];
    for (const td of toolDeltas) {
      const idx = typeof td.index === 'number' ? td.index : 0;
      const current = toolCallsByIndex.get(idx) || emptyToolCall(idx);
      if (td.id) current.id = td.id;
      if (td.function?.name) current.name = `${current.name}${td.function.name}`;
      if (td.function?.arguments !== undefined) {
        current.arguments = `${current.arguments}${normalizeIncomingToolCallArguments(td.function.arguments)}`;
      }
      toolCallsByIndex.set(idx, current);
      if (onToolCallDelta) {
        onToolCallDelta({
          index: idx,
          id: current.id || `tc-${idx + 1}`,
          name: current.name,
          arguments: current.arguments || '{}'
        });
      }
    }

    if (choice0?.finish_reason) {
      finishReason = String(choice0.finish_reason || '');
      continue;
    }
    }
  } finally {
    cleanup();
  }

  if (detectInterruptedStream && (!finishReason || (toolCallsByIndex.size > 0
      && !toolArgumentsComplete(toolCallsByIndex, finishReason, streamDone))
      || /^(length|max_tokens)$/i.test(finishReason))) {
    throw Object.assign(new Error('Model stream ended before completion'), { code: 'GOAL_MODEL_STREAM_INTERRUPTED' });
  }
  const result = buildFinalStreamResult(text, toolCallsByIndex, usage, messages, finishReason, streamDone);
  return {
    ...result,
    assistantMessage: buildAssistantMessage({
      text: result.text,
      toolCalls: result.toolCalls,
      reasoningContent,
      reasoningDetails: [...reasoningDetails.values()].sort((a, b) => (a.index ?? 0) - (b.index ?? 0)),
    })
  };
}

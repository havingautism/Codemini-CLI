import { normalizeExecutionMode } from './execution-mode.js';
import { formatLocalDate } from './command-loader.js';
import { getSearchTurnContextLine } from './provider/search-tool-registry.js';
import { getReplyLanguage } from './reply-language.js';

const EXECUTION_MODE_LABELS = {
  zh: { normal: '日常', code: '编码', crew: '协作组' },
  en: { normal: 'Daily', code: 'Coding', crew: 'Crew' },
};

function normalizeSwitchMode(mode) {
  const normalized = String(mode || '').trim().toLowerCase();
  if (!normalized) return '';
  const canonical = normalizeExecutionMode(normalized);
  return ['normal', 'code', 'crew'].includes(canonical) ? canonical : '';
}

/** One line when the session's last user-turn mode differs from this turn. */
export function buildExecutionModeSwitchNotice(previousMode, nextMode, config = {}) {
  const from = normalizeSwitchMode(previousMode);
  const to = normalizeSwitchMode(nextMode);
  if (!from || !to || from === to) return '';
  const labels = EXECUTION_MODE_LABELS[getReplyLanguage(config) === 'en' ? 'en' : 'zh'];
  if (getReplyLanguage(config) === 'en') {
    return `Execution mode switched from ${labels[from]} to ${labels[to]}.`;
  }
  return `执行模式已从${labels[from]}切换到${labels[to]}。`;
}

export function buildTurnContextPrefix(config = {}, date = new Date()) {
  const today = formatLocalDate(date);
  const en = String(config?.ui?.reply_language || '').toLowerCase() === 'en';
  const searchLine = getSearchTurnContextLine(config, { language: en ? 'en' : 'zh' });
  if (en) {
    return [
      '<runtime>',
      `Today's date (local): ${today}`,
      searchLine,
      '</runtime>'
    ].join('\n');
  }
  return [
    '<runtime>',
    `当前日期（本地）：${today}`,
    searchLine,
    '</runtime>'
  ].join('\n');
}

export function buildTurnUserPrompt({
  turnContextPrefix = '',
  projectContextSnippet = '',
  projectContextGuidance = '',
  turnRoutingContext = '',
  memoryText = '',
  userText = ''
} = {}) {
  const prefix = String(turnContextPrefix || '').trim();
  const snippet = String(projectContextSnippet || '').trim();
  const guidance = String(projectContextGuidance || '').trim();
  const routing = String(turnRoutingContext || '').trim();
  const request = String(userText || '').trim();
  const memory = String(memoryText || '').trim();

  const parts = [
    prefix,
    routing ? `<turn_context>\n${routing}\n</turn_context>` : '',
    snippet
      ? `<project_context>\n${snippet}\n${guidance ? `${guidance}\n` : ''}</project_context>`
      : '',
    memory,
    request ? `<task>\n${request}\n</task>` : ''
  ].filter(Boolean);

  return parts.join('\n\n');
}

// Older sessions persisted generated recall both before raw input and inside
// the assembled turn context. Leave the user's actual <task> body untouched.
const STORED_MEMORY_BLOCK = /(?:^|\n\n)<(retrieved_memory|memory_corrections)>\n(?=Stored memories that may be relevant \(cite the id if you use one\)\.|These entries supersede the same ids in <core_memory>:|- \[(?:preference|convention|lesson|note)\][^\n]* summary=)[\s\S]*?\n<\/\1>(?=\n\n|$)/g;

export function stripStoredMemoryBlocks(content) {
  if (typeof content !== 'string') return content;
  const wrapped = content.startsWith('<runtime>\n');
  const task = wrapped ? content.indexOf('\n\n<task>\n') : -1;
  if (!wrapped && !/^<(?:retrieved_memory|memory_corrections)>\n/.test(content)) return content;
  const prefix = task < 0 ? content : content.slice(0, task);
  const stripped = prefix.replace(STORED_MEMORY_BLOCK, '');
  if (stripped === prefix) return content;
  return task < 0 ? stripped.replace(/^\n\n/, '') : stripped + content.slice(task);
}

import { estimateMessagesTokens, estimateTextTokens } from './context-compact.js';

// Only classify generated blocks before the user's task. Never store their text.
const blocks = /<(available_skills|core_memory|memory_corrections|retrieved_memory|relevant_memory|guaranteed_memory)>\n[\s\S]*?\n<\/\1>/g;

export function estimateContextParts(messages, tools) {
  const parts = { history: 0, results: 0, system: 0, memory: 0, schemas: 0 };
  if (tools?.length) parts.schemas = estimateTextTokens(tools);
  for (const message of messages) {
    if (!message) continue;
    const total = estimateMessagesTokens([message]);
    const { role } = message;
    const content = message.model_content || message.content;
    let memory = 0;
    if (typeof content === 'string' && (role === 'system' || role === 'user')) {
      const task = content.indexOf('<task>\n');
      const prefix = role === 'system' ? content : task >= 0 ? content.slice(0, task) : '';
      for (const [block] of prefix.matchAll(blocks)) memory += estimateTextTokens(block);
    }
    const key = role === 'system' ? 'system' : role === 'tool' ? 'results' : 'history';
    parts.memory += Math.min(total, memory);
    parts[key] += Math.max(0, total - memory);
  }
  return parts;
}

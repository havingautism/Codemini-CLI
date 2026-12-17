export function normalizeTodoStatus(value) {
  const status = String(value || 'pending').trim().toLowerCase();
  return ['pending', 'in_progress', 'completed'].includes(status) ? status : 'pending';
}

export function normalizeTodos(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => ({
      content: String(item?.content || '').trim(),
      activeForm: String(item?.activeForm || '').trim(),
      status: normalizeTodoStatus(item?.status)
    }))
    .filter((item) => item.content);
}

export function countTodosByStatus(todos) {
  const items = normalizeTodos(todos);
  return {
    pending: items.filter((item) => item.status === 'pending').length,
    inProgress: items.filter((item) => item.status === 'in_progress').length,
    completed: items.filter((item) => item.status === 'completed').length,
    total: items.length
  };
}

export function countActiveTodos(todos) {
  const counts = countTodosByStatus(todos);
  return counts.total - counts.completed;
}

const TODO_TOOL_NAMES = new Set(['tasks', 'update_todos']);

export function isTodoToolName(name) {
  return TODO_TOOL_NAMES.has(String(name || '').toLowerCase().replace(/\(.*$/, ''));
}

export function settleTodosCompleted(value) {
  return normalizeTodos(value).map((item) => (
    item.status === 'completed' ? item : { ...item, status: 'completed' }
  ));
}

function settleTodoListField(target, key) {
  if (!target || !Array.isArray(target[key])) return target;
  return { ...target, [key]: settleTodosCompleted(target[key]) };
}

export function settleTodoToolCard(card) {
  if (!card || !isTodoToolName(card.name)) return card;
  let next = card;
  if (next.arguments && typeof next.arguments === 'object') {
    const args = settleTodoListField(settleTodoListField(next.arguments, 'tasks'), 'todos');
    if (args !== next.arguments) next = { ...next, arguments: args };
  }
  if (next.result && typeof next.result === 'object') {
    let result = next.result;
    result = settleTodoListField(result, 'newTodos');
    result = settleTodoListField(result, 'tasks');
    result = settleTodoListField(result, 'todos');
    if (result !== next.result) next = { ...next, result };
  }
  return next;
}

export function settleTodoCardsInSegments(segments) {
  if (!Array.isArray(segments)) return segments;
  return segments.map((segment) => {
    if (segment?.type === 'process' && Array.isArray(segment.groups)) {
      return { ...segment, groups: settleTodoCardsInSegments(segment.groups) };
    }
    if (segment?.type !== 'tools' || !Array.isArray(segment.cards)) return segment;
    return {
      ...segment,
      cards: segment.cards.map((card) => settleTodoToolCard(card)),
    };
  });
}

export function canonicalizeTodos(value) {
  const todos = [];
  const seen = new Set();
  for (const item of Array.isArray(value) ? value : []) {
    const content = String(item?.content || '').trim();
    if (!content) {
      return { error: 'invalid todo: `content` must be a non-empty string' };
    }
    if (seen.has(content)) {
      return { error: `invalid todos: duplicate content ${JSON.stringify(content)}` };
    }
    seen.add(content);
    todos.push({
      content,
      activeForm: String(item?.activeForm || '').trim(),
      status: normalizeTodoStatus(item?.status)
    });
  }
  return { todos };
}

// IDs are one-based and local to this assigned checklist. Titles and order
// cannot change, so parallel updates to different IDs do not overwrite one another.
export function updateAssignedTodos(todos, updates) {
  if (!Array.isArray(updates) || !updates.length) return { error: 'updates must be a non-empty array' };
  const next = normalizeTodos(todos);
  const seen = new Set();
  for (const { id, status } of updates.map((item) => item || {})) {
    if (!Number.isInteger(id) || id < 1 || id > next.length || seen.has(id)) {
      return { error: 'Each update needs a unique ID from the assigned checklist.' };
    }
    if (!['pending', 'in_progress', 'completed'].includes(status)) {
      return { error: 'Set status to pending, in_progress, or completed.' };
    }
    seen.add(id);
    next[id - 1].status = status;
  }
  return { todos: next };
}

// itemUpdates is false when the branch reuses a frozen schema without `updates`
// (fork branches keep the parent's tool schemas for prompt-cache reuse).
export function describeAssignedTodos(todos, canUpdate, { itemUpdates = true } = {}) {
  const items = normalizeTodos(todos);
  if (!items.length) return '';
  return [
    'Assigned checklist:',
    ...items.map((item, i) => `- ${i + 1}. [${item.status}] ${item.content}`),
    canUpdate
      ? `${itemUpdates
          ? 'Update only this checklist. Claim a pending item with tasks({"updates":[{"id":1,"status":"in_progress"}]}) (use its actual ID). Mark it completed after verifying its result, as soon as it is done.'
          : 'Update only this checklist. Send tasks with the full list, keeping every title and the order unchanged and changing only statuses. Mark an item in_progress when starting it, and completed after verifying its result, as soon as it is done.'} Before returning, sync any changed statuses and leave unfinished or unverified items open. A summary alone does not update the checklist. Do not change the titles or order.`
      : '',
  ].filter(Boolean).join('\n');
}

// A checklist snapshot from the runtime, not a model-issued tool call.
export function buildReconciledTodoCard(snapshot) {
  const id = typeof snapshot?.id === 'string' ? snapshot.id : '';
  const todos = normalizeTodos(snapshot?.todos);
  if (!id || !todos.length) return null;
  return {
    id, name: 'tasks', status: 'done', reconciled: true,
    arguments: { tasks: todos },
    result: { newTodos: todos },
  };
}

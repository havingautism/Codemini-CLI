function parseTimestamp(value) {
  const timestamp = Date.parse(value || "");
  return Number.isFinite(timestamp) ? timestamp : null;
}

function groupStartedAt(group) {
  if (group?.type === "process") {
    const starts = (group.groups || []).map(groupStartedAt).filter(Number.isFinite);
    return starts.length ? Math.min(...starts) : null;
  }
  if (group?.type === "tools") {
    const starts = (group.cards || [])
      .map((card) => parseTimestamp(card?.startedAt))
      .filter(Number.isFinite);
    return starts.length ? Math.min(...starts) : null;
  }
  return parseTimestamp(group?.startedAt);
}

function isCreatePlanCard(card) {
  const name = String(card?.name || "")
    .toLowerCase()
    .replace(/\(.*$/, "");
  return (
    name === "create_plan" ||
    name === "run_subagent" ||
    name === "fork_task" ||
    name === "preview_html" ||
    Boolean(card?.planRun)
  );
}

export function isTodoCard(card) {
  return ["tasks", "update_todos"].includes(
    String(card?.name || "").toLowerCase().replace(/\(.*$/, ""),
  );
}

function isUserInputCard(card) {
  return String(card?.name || "")
    .toLowerCase()
    .replace(/\(.*$/, "") === "request_user_input";
}

export function extractLatestTodoFromPlanSteps(steps = [], fallbackCard = null) {
  let todoCard = fallbackCard;
  const nextSteps = (Array.isArray(steps) ? steps : []).map((step) => {
    let changed = false;
    const segments = [];
    for (const segment of Array.isArray(step?.segments) ? step.segments : []) {
      if (segment?.type !== "tools" || !Array.isArray(segment.cards)) {
        segments.push(segment);
        continue;
      }
      const cards = segment.cards.filter((card) => {
        if (!isTodoCard(card)) return true;
        // A failed or in-flight full-list replacement is not a checklist
        // update. Keep the last successful list (or the assigned tasks).
        if (!card.status || card.status === "done" || card.reconciled) {
          let result = card.result;
          if (typeof result === "string") {
            try { result = JSON.parse(result); } catch {}
          }
          if (result?.ok !== false && card.resultMeta?.ok !== false) {
            // Use the structured receipt; the model-facing string may be
            // shortened, and an item update has no full list in its args.
            if (Array.isArray(card.resultMeta?.newTodos)) todoCard = { ...card, result: card.resultMeta };
            else {
              let args = card.arguments;
              if (typeof args === "string") {
                try { args = JSON.parse(args); } catch {}
              }
              if (!Array.isArray(args?.updates)) todoCard = card;
            }
          }
        }
        changed = true;
        return false;
      });
      if (cards.length) segments.push(changed ? { ...segment, cards } : segment);
    }
    return changed ? { ...step, segments } : step;
  });
  return { steps: nextSteps, todoCard };
}

function extractTodoFromGroup(group) {
  if (!group || typeof group !== "object") return { todoCards: [], rest: null };
  if (group.type === "tools") {
    const cards = Array.isArray(group.cards) ? group.cards : [];
    const todoCards = cards.filter(isTodoCard);
    const otherCards = cards.filter((card) => !isTodoCard(card));
    return {
      todoCards,
      rest: otherCards.length ? { ...group, cards: otherCards } : null,
    };
  }
  if (group.type === "process") {
    const todoCards = [];
    const restGroups = [];
    for (const inner of Array.isArray(group.groups) ? group.groups : []) {
      const extracted = extractTodoFromGroup(inner);
      todoCards.push(...extracted.todoCards);
      if (extracted.rest) restGroups.push(extracted.rest);
    }
    return {
      todoCards,
      rest: restGroups.length ? { ...group, groups: restGroups } : null,
    };
  }
  return { todoCards: [], rest: group };
}

/**
 * Pull persistent visual cards out of a tools/process group so they never stay inside a fold.
 * Returns { planCards, rest } where rest is null when the group is empty after extraction.
 */
export function extractCreatePlanFromGroup(group) {
  if (!group || typeof group !== "object") {
    return { planCards: [], rest: null };
  }

  if (group.type === "tools") {
    const cards = Array.isArray(group.cards) ? group.cards : [];
    const planCards = cards.filter(isCreatePlanCard);
    const otherCards = cards.filter((card) => !isCreatePlanCard(card));
    return {
      planCards,
      rest: otherCards.length ? { ...group, cards: otherCards } : null,
    };
  }

  if (group.type === "process") {
    const planCards = [];
    const restGroups = [];
    for (const inner of Array.isArray(group.groups) ? group.groups : []) {
      const extracted = extractCreatePlanFromGroup(inner);
      planCards.push(...extracted.planCards);
      if (extracted.rest) restGroups.push(extracted.rest);
    }
    return {
      planCards,
      rest: restGroups.length ? { ...group, groups: restGroups } : null,
    };
  }

  return { planCards: [], rest: group };
}

function isCreatePlanGroup(group) {
  if (group?.type === "tools") {
    return (group.cards || []).some(isCreatePlanCard);
  }
  if (group?.type === "process") {
    return (group.groups || []).some((inner) => extractCreatePlanFromGroup(inner).planCards.length > 0);
  }
  return false;
}

function extractUserInputFromGroup(group) {
  if (!group || typeof group !== "object") {
    return { userInputCards: [], rest: null };
  }

  if (group.type === "tools") {
    const cards = Array.isArray(group.cards) ? group.cards : [];
    const userInputCards = cards.filter(isUserInputCard);
    const otherCards = cards.filter((card) => !isUserInputCard(card));
    return {
      userInputCards,
      rest: otherCards.length ? { ...group, cards: otherCards } : null,
    };
  }

  if (group.type === "process") {
    const userInputCards = [];
    const restGroups = [];
    for (const inner of Array.isArray(group.groups) ? group.groups : []) {
      const extracted = extractUserInputFromGroup(inner);
      userInputCards.push(...extracted.userInputCards);
      if (extracted.rest) restGroups.push(extracted.rest);
    }
    return {
      userInputCards,
      rest: restGroups.length ? { ...group, groups: restGroups } : null,
    };
  }

  return { userInputCards: [], rest: group };
}

function isUserInputGroup(group) {
  if (group?.type === "tools") {
    return (group.cards || []).some(isUserInputCard);
  }
  if (group?.type === "process") {
    return extractUserInputFromGroup(group).userInputCards.length > 0;
  }
  return false;
}

// Adjacent tool calls are merged for display. An interactive card can arrive
// later in that same group; make it a boundary, not a reason to stop paging
// the ordinary calls before or after it.
export function splitProcessToolGroups(groups, isInteractive) {
  return groups.flatMap(group => {
    if (group.type !== "tools" || group.cards.length === 0) return [group];
    const parts = [];
    let interactive;
    for (const card of group.cards) {
      const next = Boolean(isInteractive(card));
      if (!parts.length || next !== interactive) {
        parts.push({ ...group, cards: [] });
        interactive = next;
      }
      parts.at(-1).cards.push(card);
    }
    return parts.length > 1 ? parts : [group];
  });
}

export const PROCESS_PAGE_SIZE = 20;

export function processRows(groups) {
  return groups.flatMap(group => {
    if (group.type === "process") return processRows(group.groups);
    if (group.type !== "tools") return [group];
    return group.cards.map(card => ({ type: "tools", cards: [card] }));
  });
}

// A null end follows incoming rows. A numeric end keeps history stationary.
export function processPage(total, pageEnd = null) {
  const end = Math.min(pageEnd ?? total, total);
  const start = Math.max(0, end - PROCESS_PAGE_SIZE);
  return {
    start, end,
    older: start || null,
    newer: end + PROCESS_PAGE_SIZE < total ? end + PROCESS_PAGE_SIZE : null,
  };
}

// Pages are aligned to the newest rows, so the last page stays full.
// The final page uses a null end and keeps following new rows.
export function processPages(total, pageEnd = null) {
  const safeTotal = Math.max(0, Number(total) || 0);
  const pageCount = Math.max(1, Math.ceil(safeTotal / PROCESS_PAGE_SIZE));
  const firstLength = safeTotal - (pageCount - 1) * PROCESS_PAGE_SIZE;
  const pages = [];
  for (let index = 0; index < pageCount; index += 1) {
    const end = index === pageCount - 1 ? safeTotal : firstLength + index * PROCESS_PAGE_SIZE;
    pages.push({
      number: index + 1,
      start: index === 0 ? 0 : end - PROCESS_PAGE_SIZE,
      end,
      pageEnd: index === pageCount - 1 ? null : end,
    });
  }
  const viewed = processPage(safeTotal, pageEnd);
  let index = pages.findIndex((item) => item.start === viewed.start && item.end === viewed.end);
  if (index < 0) {
    index = pages.findIndex((item) => viewed.end > item.start && viewed.end <= item.end);
  }
  return { page: index >= 0 ? index + 1 : pageCount, pageCount, pages };
}

// Keep the same page boundaries while reading history. Only an explicit
// jump to latest should realign the pages to newly arrived rows.
export function timelinePages(total, selection = null) {
  const frozen = selection && selection.total <= total;
  const size = frozen ? selection.total : total;
  const pages = processPages(size, frozen ? selection.end : null);
  const current = pages.pages[pages.page - 1];
  return {
    ...pages, start: current.start, end: current.end, added: total - size,
    select(number) {
      const { end, pageEnd } = pages.pages[number - 1];
      return pageEnd === null && size === total ? null : { total: size, end };
    },
  };
}

export function visibleProcessPageNumbers(page, pageCount) {
  if (pageCount <= 7) return Array.from({ length: pageCount }, (_, index) => index + 1);
  const keep = new Set([1, pageCount]);
  for (let number = page - 1; number <= page + 1; number += 1) {
    if (number >= 1 && number <= pageCount) keep.add(number);
  }
  const sorted = [...keep].sort((left, right) => left - right);
  const visible = [];
  sorted.forEach((number, index) => {
    if (index > 0 && number - sorted[index - 1] > 1) visible.push(null);
    visible.push(number);
  });
  return visible;
}

/**
 * During a reply, only the newest thinking block stays expanded.
 * Tool calls, answer text, and plans do not collapse it. The previous
 * thought collapses when the next thinking block appears.
 */
export function findLatestPinnedProcess(groups = []) {
  let pinned = null;
  for (const group of Array.isArray(groups) ? groups : []) {
    if (group?.type !== "thinking") continue;
    if (!String(group.text || "").trim() && !group.isStreaming) continue;
    pinned = {
      kind: "thinking",
      startedAt: group.startedAt || "",
      text: String(group.text || ""),
    };
  }
  return pinned;
}

export function isPinnedThinking(group, pin) {
  if (!pin || pin.kind !== "thinking" || group?.type !== "thinking") return false;
  if (pin.startedAt && group.startedAt) return pin.startedAt === group.startedAt;
  const pinText = String(pin.text || "");
  const text = String(group.text || "");
  return Boolean(pinText) && (text === pinText || text.startsWith(pinText));
}

function peelTrailingTextGroups(pending) {
  const textGroups = [];
  while (pending.at(-1)?.type === "text") {
    textGroups.unshift(pending.pop());
  }
  return textGroups;
}

function findFinalAnswerIndex(groups = []) {
  for (let index = groups.length - 1; index >= 0; index -= 1) {
    const group = groups[index];
    if (group?.type === "text" && String(group.text || "").trim()) return index;
  }
  return -1;
}

export function extractLatestTodoFromGroups(groups = []) {
  let latestTodo = null;
  for (const group of Array.isArray(groups) ? groups : []) {
    const extracted = extractTodoFromGroup(group);
    if (extracted.todoCards.length) latestTodo = extracted.todoCards.at(-1);
  }
  return latestTodo;
}

function pullTodosFromGroups(groups = []) {
  const todoCards = [];
  const source = [];
  for (const group of Array.isArray(groups) ? groups : []) {
    const extracted = extractTodoFromGroup(group);
    todoCards.push(...extracted.todoCards);
    if (extracted.rest) source.push(extracted.rest);
  }
  return { todoCards, source, latestTodo: todoCards.at(-1) || null };
}

function todoLayoutItem(latestTodo) {
  return latestTodo
    ? { type: "group", group: { type: "tools", cards: [latestTodo] } }
    : null;
}

/** Fold process groups; keep persistent visual cards in chronological order before the final answer. */
export function layoutAnswerProcessWithPlans(
  groups = [],
  fallbackStartedAt = null,
  { fold = true, omitTodo = false } = {},
) {
  const { source, latestTodo } = pullTodosFromGroups(groups);
  const visibleTodo = omitTodo ? null : latestTodo;
  const answerIndex = findFinalAnswerIndex(source);
  const finalAnswer = answerIndex >= 0 ? source[answerIndex] : null;
  const hasFoldCandidate = Boolean(fold && finalAnswer && answerIndex > 0);

  if (!hasFoldCandidate) {
    const parkedTodo = todoLayoutItem(visibleTodo);
    return {
      hasFold: false,
      hasTodo: Boolean(latestTodo),
      items: [
        ...source.map((group) => ({ type: "group", group })),
        ...(parkedTodo ? [parkedTodo] : []),
      ],
      durationMs: 0,
    };
  }

  const beforeAnswer = source.slice(0, answerIndex);
  const trailing = source.slice(answerIndex + 1);
  const items = [];
  let pendingProcess = [];

  const flushProcess = () => {
    if (!pendingProcess.length) return;
    items.push({ type: "fold", groups: pendingProcess });
    pendingProcess = [];
  };

  const pushPlanCards = (planCards) => {
    if (!planCards.length) return;
    flushProcess();
    items.push({ type: "group", group: { type: "tools", cards: planCards } });
  };

  for (const group of beforeAnswer) {
    if (isCreatePlanGroup(group)) {
      const { planCards, rest } = extractCreatePlanFromGroup(group);
      if (rest) pendingProcess.push(rest);
      pushPlanCards(planCards);
      continue;
    }
    if (isUserInputGroup(group)) {
      const { userInputCards, rest } = extractUserInputFromGroup(group);
      const precedingText = peelTrailingTextGroups(pendingProcess);
      if (rest) pendingProcess.push(rest);
      flushProcess();
      for (const textGroup of precedingText) {
        items.push({ type: "group", group: textGroup });
      }
      if (userInputCards.length) {
        items.push({ type: "group", group: { type: "tools", cards: userInputCards } });
      }
      continue;
    }
    pendingProcess.push(group);
  }
  flushProcess();
  const parkedTodo = todoLayoutItem(visibleTodo);
  if (parkedTodo) items.push(parkedTodo);
  items.push({ type: "group", group: finalAnswer });
  for (const group of trailing) {
    items.push({ type: "group", group });
  }

  const foldGroups = items
    .filter((item) => item.type === "fold")
    .flatMap((item) => item.groups || []);
  const answerStartedAt = parseTimestamp(finalAnswer.startedAt);
  const starts = foldGroups.map(groupStartedAt).filter(Number.isFinite);
  const fallback = parseTimestamp(fallbackStartedAt);
  if (Number.isFinite(fallback)) starts.push(fallback);
  const durationMs =
    Number.isFinite(answerStartedAt) && starts.length
      ? Math.max(0, answerStartedAt - Math.min(...starts))
      : 0;

  return {
    hasFold: items.some((item) => item.type === "fold" && item.groups?.length),
    hasTodo: Boolean(latestTodo),
    items,
    durationMs,
  };
}

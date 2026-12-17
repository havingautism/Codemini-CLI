import { memo, useState } from "react";
import { CaretDown, Check, ListBullets } from "@/lib/icons";
import { DisclosureRowButton } from "@/components/DisclosureLeading.jsx";
import { useVerticalScrollEdges } from "@/hooks/use-horizontal-scroll-edges.js";
import { cn } from "@/lib/utils";
import { t } from "../../i18n/index.js";

function countTodosByStatus(todos = []) {
  let pending = 0;
  let inProgress = 0;
  let completed = 0;
  for (const todo of todos) {
    if (todo.status === "completed") completed += 1;
    else if (todo.status === "in_progress") inProgress += 1;
    else pending += 1;
  }
  return { pending, inProgress, completed };
}

function formatTodoStatusSummary(todos = []) {
  const { pending, inProgress, completed } = countTodosByStatus(todos);
  const parts = [];
  if (completed > 0) {
    parts.push(t("tasksCompletedCount").replace("{count}", String(completed)));
  }
  if (inProgress > 0) {
    parts.push(t("tasksInProgress").replace("{count}", String(inProgress)));
  }
  if (pending > 0) {
    parts.push(t("tasksPending").replace("{count}", String(pending)));
  }
  return parts.join(" · ");
}

function todoItemsEqual(left = [], right = []) {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index];
    const b = right[index];
    if (
      a?.content !== b?.content ||
      a?.activeForm !== b?.activeForm ||
      a?.status !== b?.status
    ) {
      return false;
    }
  }
  return true;
}

export function TodoList({ todos, active = true }) {
  if (!todos?.length) return null;

  return (
    <div className="codemini-task-list flex flex-col" role="list">
      {todos.map((todo, i) => {
        const completed = todo.status === "completed";
        const inProgress = active && todo.status === "in_progress";
        return (
          <div
            key={`${todo.content || todo.activeForm || "todo"}-${i}`}
            className="flex min-h-8 min-w-0 items-start gap-2.5 px-1 py-1.5 text-[13px] leading-5"
            data-task-status={todo.status}
            role="listitem"
          >
            <span
              aria-hidden="true"
              className={cn(
                "relative mt-0.5 flex size-[15px] shrink-0 items-center justify-center",
                completed && "rounded-full bg-(--accent-green-bg) text-(--accent-green)",
                !completed && !inProgress && "rounded-full border border-[color:color-mix(in_srgb,var(--text-primary)_22%,transparent)]",
              )}
            >
              {completed ? <Check size={9} weight="bold" /> : null}
              {inProgress ? <span className="codemini-task-spinner" /> : null}
            </span>
            <span
              className={cn(
                "min-w-0 flex-1 break-words font-normal tracking-[-0.006em] text-(--text-primary)",
                completed && "text-(--text-muted) line-through decoration-[color:color-mix(in_srgb,var(--text-muted)_45%,transparent)]",
                inProgress && "text-(--text-primary)",
              )}
            >
              {todo.content || todo.activeForm}
            </span>
          </div>
        );
      })}
    </div>
  );
}

const todoOpenByKey = new Map();

export const TodoCard = memo(function TodoCard({
  todos = [],
  persistKey = "",
  variant = "inline",
  active = true,
}) {
  // A parked checklist preserves its recorded items, but no longer animates a running step.
  const displayTodos = active ? todos : todos.map((todo) =>
    todo.status === "in_progress" ? { ...todo, status: "pending" } : todo);
  const isDock = variant === "dock";
  const [open, setOpen] = useState(() =>
    persistKey ? todoOpenByKey.get(persistKey) === true : false,
  );
  const scrollEdges = useVerticalScrollEdges(open && todos.length > 0);
  const summary = formatTodoStatusSummary(displayTodos);
  const toggleOpen = () => {
    setOpen((value) => {
      const next = !value;
      if (persistKey) todoOpenByKey.set(persistKey, next);
      return next;
    });
  };

  if (isDock) {
    return (
      <section
        className="codemini-message-surface relative w-full overflow-hidden rounded-xl"
        aria-label={t("tasksTitle")}
      >
        <button
          type="button"
          className="msg-process-row flex min-h-11 w-full min-w-0 cursor-pointer select-none items-center gap-2.5 px-3 py-2.5 text-left text-[13px] transition-colors duration-150 hover:bg-[var(--bg-hover)] focus-visible:relative focus-visible:z-10"
          onClick={toggleOpen}
          aria-expanded={open}
        >
          <ListBullets size={14} className="shrink-0 text-(--text-secondary)" aria-hidden="true" />
          <span className="shrink-0 text-[13px] font-semibold tracking-[-0.01em] text-(--text-primary)">
            {t("tasksTitle")}
          </span>
          {summary ? (
            <span className="min-w-0 truncate text-[12px] font-normal tabular-nums text-(--text-muted)">
              {summary}
            </span>
          ) : null}
          <CaretDown
            size={12}
            className={cn(
              "ml-auto shrink-0 text-(--text-muted) transition-transform duration-150",
              !open && "rotate-180",
            )}
            aria-hidden="true"
          />
        </button>
        {open ? (
          todos.length > 0 ? (
            <div {...scrollEdges} className="codemini-fold-body codemini-tasks-list max-h-[min(14rem,35dvh)] overflow-y-auto px-3 py-2">
              <TodoList todos={displayTodos} />
            </div>
          ) : (
            <div className="px-3 pt-2 pb-3 text-[13px] text-(--text-muted)">
              {t("todosEmpty")}
            </div>
          )
        ) : null}
      </section>
    );
  }

  return (
    <section
      className="codemini-disclosure msg-process-meta relative w-full"
      aria-label={t("tasksTitle")}
    >
      <DisclosureRowButton
        open={open}
        onClick={toggleOpen}
        className="codemini-process-trigger"
        icon={<ListBullets size={14} aria-hidden="true" />}
      >
        <span className="shrink-0">{t("tasksTitle")}</span>
        {summary ? (
          <>
            <span className="codemini-disclosure-sep" aria-hidden="true" />
            <span className="msg-process-meta__detail min-w-0 truncate tabular-nums">
              {summary}
            </span>
          </>
        ) : null}
      </DisclosureRowButton>
      {open ? (
        todos.length > 0 ? (
          <div className="codemini-disclosure-tree">
            <div {...scrollEdges} className="codemini-tasks-list max-h-[min(20rem,55dvh)] overflow-y-auto">
              <TodoList todos={displayTodos} />
            </div>
          </div>
        ) : (
          <div className="codemini-disclosure-body text-[13px] text-(--text-muted)">
            {t("todosEmpty")}
          </div>
        )
      ) : null}
    </section>
  );
}, (prev, next) =>
  prev.persistKey === next.persistKey &&
  prev.variant === next.variant &&
  prev.active === next.active &&
  todoItemsEqual(prev.todos, next.todos),
);

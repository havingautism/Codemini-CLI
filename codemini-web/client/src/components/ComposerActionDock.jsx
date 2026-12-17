import { useId, useState } from "react";
import { CaretDown, CaretUp, ListBullets, Target } from "@/lib/icons";
import { GoalMessageCard } from "@/components/GoalComposer.jsx";
import { TodoList } from "@/components/TodoList.jsx";
import { t } from "../../i18n/index.js";

const goalStatusKeys = {
  active: "goalStatusActive", paused: "goalStatusPaused", exhausted: "goalStatusExhausted",
  completed: "goalStatusCompleted", failed: "goalStatusFailed",
};

export function ComposerActionDock({ goal, todo, busy, onControl }) {
  const [selection, setSelection] = useState({ key: "", expanded: false });
  const id = useId();
  const items = [
    goal && { key: "goal", Icon: Target, label: t("goalCardTitle"), summary: t(goalStatusKeys[goal.status] || "goalStatusStarting"),
      content: <GoalMessageCard key={goal.id} goalState={goal} turnActive={busy} onControl={onControl} docked /> },
    todo && { key: "tasks", Icon: ListBullets, label: t("tasksTitle"), summary: `${todo.todos.filter(item => item.status === "completed").length}/${todo.todos.length}`,
      content: <TodoList todos={todo.todos} /> },
  ].filter(Boolean);

  if (!items.length) return null;
  const selected = items.find(item => item.key === selection.key) || items[0];
  const open = selection.expanded && selection.key === selected.key ? selected.key : "";
  const toggle = key => setSelection({ key, expanded: open !== key });
  const arrowLabel = `${t(open ? "dockCollapse" : "dockExpand")} ${selected.label}`;
  return <div className="codemini-action-dock">
    <div className="codemini-action-dock-tabs" style={{"--visible-actions": items.length}}>
      {items.map(({key, Icon, label, summary}) =>
        <button type="button" key={key} data-dock-tab={key} id={`${id}-${key}-tab`}
          aria-controls={`${id}-${key}-panel`} aria-expanded={open === key}
          onClick={() => toggle(key)}>
          <Icon size={15} aria-hidden="true" /><span className="dock-tab-label">{label}</span>
          <span className="dock-tab-summary">{summary}</span>
        </button>
      )}
      <button type="button" className="codemini-action-dock-toggle"
        aria-label={arrowLabel} title={arrowLabel}
        aria-expanded={Boolean(open)} aria-controls={`${id}-${selected.key}-panel`}
        onClick={() => toggle(selected.key)}>
        {open ? <CaretUp size={16} aria-hidden="true" /> : <CaretDown size={16} aria-hidden="true" />}
      </button>
    </div>
    {items.map(({key, content}) =>
      <div key={key} id={`${id}-${key}-panel`} role="region" aria-labelledby={`${id}-${key}-tab`}
        data-dock-panel={key} hidden={open !== key} className="codemini-action-dock-panel">
        {content}
      </div>
    )}
  </div>;
}

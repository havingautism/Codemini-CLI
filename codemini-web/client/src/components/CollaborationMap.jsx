import { useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { GitBranch, TreeStructure, UserCircle } from "@/lib/icons";
import { TodoList } from "./TodoList.jsx";
import { CREW_PHASE_LABEL_KEY } from "@/lib/crew-progress-ui.js";
import { statusLabel } from "@/lib/delegation-label.js";
import { collaborationGroups, flattenBranches, hasCollaboration } from "@/lib/collaboration-map.js";
import { formatDurationMs } from "../../../../src/core/usage-timing.js";
import { t } from "../../i18n/index.js";
import "./collaboration-map.css";

const finished = node => ["completed", "merged", "survey_done"].includes(node.phase);
const active = node => ["executing", "running", "reviewing", "planning", "merging"].includes(node.phase);
const title = node => node.name || t(node.kind === "fork" ? "forkBranch" : "subagentWorker");
function phaseText(node) {
  const key = node.kind === "crew" && CREW_PHASE_LABEL_KEY[node.phase];
  return key ? t(key) : statusLabel(node.phase, node.kind, node.stopReason);
}

function Branches({ nodes, selected, pick }) {
  return <ul>{nodes.map(node => {
    const Icon = node.kind === "fork" ? GitBranch : UserCircle;
    const tone = finished(node) ? "green" : active(node) ? "blue" : node.phase === "failed" ? "red" : "orange";
    return <li key={node.id}>
      <button type="button" aria-pressed={node === selected} onClick={() => pick(node.id)} title={title(node)}>
        <b><Icon size={16} /><span className="truncate">{title(node)}</span></b>
        <small style={{ color: "var(--accent-" + tone + ")" }}>{phaseText(node)}
          {Number.isFinite(node.duration) && " · " + formatDurationMs(node.duration)}
        </small>
      </button>
      {node.children.length > 0 && <Branches nodes={node.children} selected={selected} pick={pick} />}
    </li>;
  })}</ul>;
}

function MapContent({ messages, runtime }) {
  const [turn, setTurn] = useState("");
  const [selectedId, pick] = useState(null);
  const groups = collaborationGroups(messages, runtime);
  const group = groups.find(item => item.id === turn) || groups[0];
  if (!group) return null;
  const nodes = flattenBranches(group.nodes);
  const selected = selectedId === "" ? null : nodes.find(node => node.id === selectedId) || nodes.find(active) || nodes[0];
  const progress = t("mapProgress").replace("{done}", nodes.filter(finished).length).replace("{total}", nodes.length);
  return <DialogContent closeOnOutsideClick className="library-dialog flex max-h-[90dvh] flex-col overflow-hidden p-0 sm:max-w-[min(900px,94vw)]">
    <DialogHeader>
      <DialogTitle className="flex flex-wrap items-center gap-x-2">
        <TreeStructure size={17} />{t("mapTitle")}
        <span className="ml-auto text-xs font-normal text-(--text-secondary)">{progress}</span>
      </DialogTitle>
      {groups.length > 1 && <select aria-label={t("mapTurn")} className="max-w-full h-8 truncate rounded-(--radius-control) bg-(--control-fill) px-2 py-1 text-xs"
        value={group.id} onChange={event => { setTurn(event.target.value); pick(null); }}>
        {groups.map((item, index) => <option key={item.id} value={item.id}>
          {groups.length - index} · {String(item.title || t("mapTitle")).slice(0, 90)}
        </option>)}
      </select>}
    </DialogHeader>
    <div className="cm-map min-h-0 overflow-y-auto">
      <div className="cm-map-scroll">
        <div className="cm-map-tree">
          <button type="button" aria-pressed={!selected} onClick={() => pick("")}>
            <b><TreeStructure size={16} />{t("mapMain")}</b>
            <small>{progress}</small>
          </button>
          <Branches nodes={group.nodes} selected={selected} pick={pick} />
        </div>
      </div>
      <div key={selected?.id || group.id} className="cm-map-detail">
        {selected ? <>
          <h3>{title(selected)}</h3>
          <span className="text-xs text-(--accent-blue)">{phaseText(selected)}</span>
          {selected.task && <p>{selected.task}</p>}
          {selected.todos.length > 0 && <>
            <h4>{t("tasksTitle")}</h4>
            <TodoList todos={selected.todos} active={active(selected)} />
          </>}
          {selected.summary && selected.summary !== selected.task && <>
            <h4>{t("trajectoryInspectSummary")}</h4><p>{selected.summary}</p>
          </>}
          {selected.model && <p className="text-xs text-(--text-muted)">{selected.model}</p>}
          <div className="mt-4 flex justify-between gap-2 border-t border-(--border-default) pt-3 text-xs text-(--text-secondary)">
            {t("mapTokens")}<span>{selected.tokens > 0 ? selected.tokens.toLocaleString() : t("mapUnknown")}</span>
          </div>
        </> : <>
          <h3>{t("mapMain")}</h3>
          {group.title && <p>{group.title}</p>}
          {nodes.map(node => <button key={node.id} type="button" className="flex w-full items-center justify-between gap-3 py-2 text-left hover:text-(--accent-blue)" onClick={() => pick(node.id)}>
            <span className="truncate">{title(node)}</span><small className="shrink-0">{phaseText(node)}</small>
          </button>)}
        </>}
      </div>
    </div>
  </DialogContent>;
}

export function CollaborationMap({ messages, runtime }) {
  const [open, setOpen] = useState(false);
  if (!hasCollaboration(messages, runtime)) return null;
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild>
      <button type="button" className="inline-flex shrink-0 items-center gap-1 rounded-md px-1 py-1 text-[11px] text-(--text-muted) hover:bg-(--bg-hover) hover:text-(--text-primary)"
        title={t("mapTitle")} aria-label={t("mapTitle")}>
        <TreeStructure size={15} /><span className="hidden xl:inline">{t("mapTitle")}</span>
      </button>
    </DialogTrigger>
    {open && <MapContent messages={messages} runtime={runtime} />}
  </Dialog>;
}

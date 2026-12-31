import { useCallback, useState } from "react";
import { CaretDown, CaretRight, Check, Minus, Plus, Undo } from "@/lib/icons";
import { FileTypeIcon } from "./FileTypeIcon.jsx";
import { actionLabel } from "./GitControls.jsx";
import { t } from "../../i18n/index.js";

const colors = {
  M: "text-(--accent-orange)", A: "text-(--accent-green)", D: "text-(--accent-red)",
  U: "text-(--accent-red)", R: "text-(--accent-green)", "?": "text-(--text-muted)",
};

export function GitFileList({ files, active, onSelect, compare, disabled, run }) {
  const [collapsed, setCollapsed] = useState({});
  const reveal = useCallback(node => {
    node?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, []);
  const groups = compare ? [[null, files]] : ["conflicts", "staged", "changes"]
    .map(group => [group, files.filter(file => file.group === group)]).filter(([, rows]) => rows.length);
  function tool(action, Icon, path) {
    const label = actionLabel(action);
    return <button type="button" className="rail-tool" disabled={disabled} title={label}
      aria-label={path ? label + " · " + path : label} onClick={() => run({ action, path })}>
      <Icon size={15} />
    </button>;
  }
  return <div className="git-file-list">
    {groups.map(([group, rows]) => {
      const staged = group === "staged";
      const conflict = group === "conflicts";
      const label = t(conflict ? "gitConflicts" : staged ? "gitStaged" : "gitChanges");
      return <section key={group || "compare"} aria-label={compare ? t("gitCompare") : label}>
        {!compare && <div className="git-group">
          <button type="button" aria-expanded={!collapsed[group]} className="flex flex-1 items-center gap-1.5 self-stretch"
            onClick={() => setCollapsed(old => ({ ...old, [group]: !old[group] }))}>
            {collapsed[group] ? <CaretRight size={13} /> : <CaretDown size={13} />}
            {label}<span className="font-normal text-muted-foreground">{rows.length}</span>
          </button>
          {!conflict && tool(staged ? "unstageAll" : "stageAll", staged ? Minus : Plus)}
        </div>}
        {!collapsed[group] && rows.map(file => {
          const path = file.path.replaceAll("\\", "/");
          const split = path.lastIndexOf("/");
          const current = file === active;
          return <div key={file.path} ref={current ? reveal : undefined} className="git-row" data-active={current || undefined}>
            <button type="button" aria-current={current ? "true" : undefined} onClick={() => onSelect(file)}
              className="rail-file-row flex h-full min-w-0 flex-1 items-center gap-1.5 pl-2 text-left text-[13px]"
              title={file.oldPath ? file.oldPath + " → " + file.path : file.path}>
              <FileTypeIcon path={path} size="sm" />
              <span className="min-w-0 truncate">{path.slice(split + 1)}</span>
              {split > 0 && <span dir="rtl" className="min-w-0 max-w-[45%] shrink-[2] truncate text-xs text-muted-foreground">
                <bdi>{path.slice(0, split)}</bdi>
              </span>}
            </button>
            {!compare && <div className="git-row-tools">
              {group === "changes" && ["M", "D"].includes(file.status) && tool("discard", Undo, file.path)}
              {conflict ? tool("resolve", Check, file.path) : staged ? tool("unstage", Minus, file.path) : tool("stage", Plus, file.path)}
            </div>}
            <span className={"w-5 shrink-0 text-center font-mono text-xs " + (colors[file.status] || "")}>{file.status}</span>
          </div>;
        })}
      </section>;
    })}
  </div>;
}

import { useCallback, useState } from "react";
import { CaretDown, CaretRight, Check, Minus, Plus, Undo } from "@/lib/icons";
import { FileTypeIcon } from "./FileTypeIcon.jsx";
import { actionLabel } from "./GitControls.jsx";
import { t } from "../../i18n/index.js";

const colors = {
  M: "text-(--git-modified-text)", A: "text-(--git-added-text)", D: "text-(--accent-red)",
  U: "text-(--accent-red)", R: "text-(--git-added-text)", "?": "text-(--text-muted)",
};

export function GitFileList({ files, active, onSelect, compare, disabled, run }) {
  const [collapsed, setCollapsed] = useState({});
  const reveal = useCallback(node => {
    if (!node) return;
    const observer = new ResizeObserver(() => {
      node.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
    observer.observe(node.closest(".git-file-list"));
    return () => observer.disconnect();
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
          const name = path.slice(split + 1);
          const tail = name.length > 16 ? Array.from(name).slice(-9).join("") : "";
          const current = file === active;
          return <div key={file.path} ref={current ? reveal : undefined} className="git-row" data-active={current || undefined}>
            <button type="button" aria-label={file.path} aria-current={current ? "true" : undefined} onClick={() => onSelect(file)}
              className="rail-file-row flex h-full min-w-0 flex-1 items-center gap-1.5 pl-2 text-left text-[13px]"
              title={file.oldPath ? file.oldPath + " → " + file.path : file.path}>
              <FileTypeIcon path={path} size="sm" />
              <span className="git-file-label">
                <span className="flex min-w-0">
                  <span className="truncate">{name.slice(0, name.length - tail.length)}</span>
                  {tail && <span className="max-w-[65%] shrink-0 truncate" dir="rtl"><bdi>{tail}</bdi></span>}
                </span>
                {split > 0 && <span dir="rtl" className="git-file-folder truncate text-left text-xs text-muted-foreground">
                  <bdi>{path.slice(0, split)}</bdi>
                </span>}
              </span>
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

"use client";

import { useState, type ReactNode, type ComponentProps } from "react";
import { ChevronDownIcon, FolderIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { mono, paper } from "./surfaces";

export interface FileTreeNode {
  path: string;
  name: string;
  depth: number;
  kind: "folder" | "file";
  parent?: string;
  file?: unknown;
}

export function FileTree({
  nodes, renderFile, label, totalAdditions, totalDeletions, className, ...props
}: ComponentProps<"div"> & {
  nodes: FileTreeNode[];
  renderFile: (node: FileTreeNode) => ReactNode;
  label: string;
  totalAdditions: number;
  totalDeletions: number;
}) {
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const toggle = (path: string) => setCollapsed(previous => {
    const next = new Set(previous);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    return next;
  });

  return (
    <div
      data-slot="file-tree"
      className={cn(
        paper,
        "flex w-full max-w-sm flex-col gap-2 rounded-2xl px-3.5 pt-3.5 pb-2",
        className,
      )}

      {...props}
    >
      <div className="flex items-baseline justify-between px-1">
        <span className="text-[13.5px] font-medium">{label}</span>
        <span className={cn(mono, "tabular-nums")}>
          <span className="text-emerald-600 dark:text-emerald-400">
            +{totalAdditions}
          </span>{" "}
          <span className="text-red-600 dark:text-red-400">
            −{totalDeletions}
          </span>
        </span>
      </div>

      <div className="flex flex-col">
        {nodes.filter(node => !node.parent || !collapsed.has(node.parent)).map((node) => (
          node.kind === "folder" ? (
            <button key={node.path} type="button" aria-expanded={!collapsed.has(node.path)}
              onClick={() => toggle(node.path)}
              className="group/folder flex items-center gap-2 rounded-lg px-1 py-1 text-start text-[13px] transition-colors">
              <ChevronDownIcon className={cn("text-muted-foreground size-3 shrink-0", collapsed.has(node.path) && "-rotate-90")} />
              <FolderIcon className="text-muted-foreground size-3.5 shrink-0" />
              <span title={node.name} className="text-foreground/60 min-w-0 flex-1 truncate transition-colors group-hover/folder:text-foreground group-focus-visible/folder:text-foreground">{node.name}</span>
            </button>
          ) : (
            <div key={node.path} className={node.depth ? "ps-6" : undefined}>{renderFile(node)}</div>
          )
        ))}
      </div>
    </div>
  );
}

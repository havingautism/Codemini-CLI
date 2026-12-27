import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { DiffPreview } from "./DiffPreview.jsx";
import { fetchGitDiff } from "@/hooks/use-api";
import { FileTypeIcon } from "@/components/FileTypeIcon.jsx";
import { ArrowClockwise } from "@/lib/icons";
import { cn } from "@/lib/utils";
import { t } from "../../i18n/index.js";

const statusColors = {
  M: "text-(--accent-orange)",
  A: "text-(--accent-green)",
  D: "text-(--accent-red)",
  "?": "text-(--text-muted)",
};

export function GitChangesPanel({
  sessionId,
  projectCwd = "",
  showHeader = true,
  selectedFile: selectedFileProp,
  onSelectedFileChange,
}) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [selectedFileInternal, setSelectedFileInternal] = useState(selectedFileProp || null);
  const selectedFile = onSelectedFileChange ? selectedFileProp ?? null : selectedFileInternal;
  const setSelectedFile = (value) => {
    const next = typeof value === "function" ? value(selectedFile) : value;
    if (onSelectedFileChange) onSelectedFileChange(next);
    else setSelectedFileInternal(next);
  };

  const files = data?.files ?? [];
  const [failed, setFailed] = useState(false);
  const request = useRef(0);
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;

  const reload = useCallback(async () => {
    const id = ++request.current;
    if (!projectCwd?.trim()) return;
    setLoading(true);
    setFailed(false);
    try {
      const result = await fetchGitDiff(sessionIdRef.current);
      if (id === request.current) setData(result);
    } catch {
      if (id === request.current) setFailed(true);
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, [projectCwd]);

  useEffect(() => {
    setData(null);
    setFailed(false);
    setLoading(false);
    reload();
    return () => { request.current++; };
  }, [reload]);

  useEffect(() => {
    if (files.length && !files.some(file => file.path === selectedFile)) {
      setSelectedFile(files[0].path);
    }
  }, [files, selectedFile]);

  const patchForFile = useMemo(() => {
    if (!selectedFile || !data?.patch) return "";
    return data.patch.split(/(?=^diff --git )/m).filter(block => {
      const match = block.match(/^diff --git a\/(.+) b\/(.+)$/m);
      return match && (match[2] === selectedFile || match[1] === selectedFile);
    }).join("");
  }, [data?.patch, selectedFile]);

  const content = loading && !data ? (
    <div className="flex-1 flex items-center justify-center py-12 text-(--text-muted) text-[13px]">
      {t("gitDiffLoading")}
    </div>
  ) : failed || !files.length ? (
    <div role="status" className="flex flex-1 items-center justify-center text-[13px] text-muted-foreground">
      {t(failed ? "gitDiffLoadFailed" : "gitDiffNoChanges")}
    </div>
  ) : (
    <div className="flex min-h-0 flex-1 flex-col gap-2 px-2 pb-2 @min-[640px]:flex-row">
      <div className="max-h-[40%] shrink-0 overflow-y-auto @min-[640px]:max-h-none @min-[640px]:w-[34%]">
        {files.map(file => {
          const path = file.path.replaceAll("\\", "/");
          const split = path.lastIndexOf("/");
          const active = selectedFile === file.path;
          return (
            <button
              key={file.path}
              type="button"
              aria-current={active ? "true" : undefined}
              onClick={() => setSelectedFile(file.path)}
              title={file.path}
              className={cn(
                "rail-file-row flex h-8 w-full items-center gap-2 px-2 text-left text-[13px] transition-colors focus-visible:-outline-offset-2",
                active ? "bg-(--control-selected) text-foreground" : "text-(--text-secondary) hover:bg-(--bg-hover) hover:text-foreground",
              )}
            >
              <FileTypeIcon path={path} size="sm" />
              <span className="max-w-[75%] shrink-0 truncate">{path.slice(split + 1)}</span>
              {split > 0 && <span dir="rtl" className="min-w-0 truncate text-xs text-muted-foreground"><bdi>{path.slice(0, split)}</bdi></span>}
              <span className={cn("ml-auto w-4 shrink-0 text-center font-mono text-xs", statusColors[file.status])}>
                {file.status}
              </span>
            </button>
          );
        })}
      </div>
      <div aria-hidden="true" className="-mx-2 shrink-0 border-t border-(--border-default) @min-[640px]:hidden" />
      <div key={selectedFile} className="min-h-0 min-w-0 flex-1 overflow-auto">
        {patchForFile ? (
          <DiffPreview path={selectedFile} preview={patchForFile} fillPanel />
        ) : (
          <p className="p-4 text-center text-xs text-muted-foreground">
            {files.some(file => file.path === selectedFile && file.status === "?") && t("gitDiffUntracked") + " · "}
            {t("gitDiffNoDiffAvailable")}
          </p>
        )}
      </div>
    </div>
  );

  return (
    <div className="@container flex min-h-0 flex-1 flex-col overflow-hidden" aria-busy={loading}>
      {showHeader && (
        <div className="flex h-11 shrink-0 items-center gap-2 pl-4 pr-2">
          <span className="mr-auto text-[13px] font-medium">
            {data && !failed ? t("gitDiffFileCount").replace("{{count}}", files.length) : t("gitDiffTitle")}
          </span>
          {data && !failed && files.length > 0 && (
            <span className="flex gap-1.5 font-mono text-xs tabular-nums">
              <span className="text-emerald-600 dark:text-emerald-400">+{data.linesAdded}</span>
              <span className="text-red-600 dark:text-red-400">−{data.linesRemoved}</span>
            </span>
          )}
          <button type="button" className="rail-tool" onClick={reload} disabled={loading}
            title={t("refresh")} aria-label={t("refresh")}>
            <ArrowClockwise size={15} className={loading ? "animate-spin" : ""} />
          </button>
        </div>
      )}
      {content}
    </div>
  );
}

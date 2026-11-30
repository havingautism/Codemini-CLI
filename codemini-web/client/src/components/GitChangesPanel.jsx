import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { PatchDiff } from "@pierre/diffs/react";
import { fetchGitDiff } from "@/hooks/use-api";
import { FileTypeIcon } from "@/components/FileTypeIcon.jsx";
import { cn } from "@/lib/utils";
import { t } from "../../i18n/index.js";
import {
  fileChangeDiffOptions,
  prepareFileChangeDiff,
} from "@/lib/file-change-preview.js";
import { usePatchThemeType } from "@/hooks/use-patch-theme.js";

const statusColors = {
  M: "text-(--accent-orange)",
  A: "text-(--accent-green)",
  D: "text-(--accent-red)",
  "?": "text-(--text-muted)",
};

function formatDiffPath(filePath) {
  if (!filePath) return "";
  const value = filePath.replace(/\\/g, "/").trim();
  if (!value) return "";
  const parts = value.replace(/\\/g, "/").split("/").filter(Boolean);
  if (parts.length <= 2) return value;
  return `.../${parts.slice(-2).join("/")}`;
}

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
  const themeType = usePatchThemeType();

  const getPatchForFile = useCallback(
    (filePath) => {
      if (!data?.patch || !filePath) return "";
      const lines = data.patch.split("\n");
      const result = [];
      let inFile = false;
      for (const line of lines) {
        if (line.startsWith("diff --git ")) {
          const match = line.match(/^diff --git a\/(.+) b\/(.+)$/);
          if (match && (match[1] === filePath || match[2] === filePath)) {
            inFile = true;
            result.push(line);
          } else {
            inFile = false;
          }
        } else if (inFile) {
          result.push(line);
        }
      }
      return result.join("\n");
    },
    [data?.patch],
  );

  const filesWithDiff = useMemo(() => {
    if (!Array.isArray(data?.files)) return [];
    return data.files.filter((file) => getPatchForFile(file.path).trim());
  }, [data?.files, getPatchForFile]);

  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;

  useEffect(() => {
    if (!String(projectCwd || "").trim()) {
      setData(null);
      setLoading(false);
      return undefined;
    }
    let active = true;
    setLoading(true);
    fetchGitDiff(sessionIdRef.current)
      .then((res) => {
        if (active) setData(res);
      })
      .catch(() => {
        if (active) setData(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [projectCwd]);

  useEffect(() => {
    if (loading) return;
    if (!filesWithDiff.length) return;
    if (
      !selectedFile ||
      !filesWithDiff.some((file) => file.path === selectedFile)
    ) {
      setSelectedFile(filesWithDiff[0].path);
    }
  }, [filesWithDiff, loading, selectedFile]);

  const patchForFile = useMemo(
    () => prepareFileChangeDiff(getPatchForFile(selectedFile), { path: selectedFile }),
    [getPatchForFile, selectedFile],
  );

  const content = loading ? (
    <div className="flex-1 flex items-center justify-center py-12 text-(--text-muted) text-[13px]">
      {t("gitDiffLoading")}
    </div>
  ) : !filesWithDiff.length ? (
    <div className="flex-1 flex items-center justify-center py-12 text-(--text-muted) text-[13px]">
      {t("gitDiffNoChanges")}
    </div>
  ) : (
    <div className="flex-1 flex min-h-0 gap-2 border-t border-(--border-default) p-2">
      {/* File list sidebar */}
      <div className="w-[200px] shrink-0 overflow-y-auto rounded-md border border-(--border-default) bg-(--bg-primary) py-1">
        {filesWithDiff.map((f) => {
          const displayPath = formatDiffPath(f.path);
          return (
            <button
              key={f.path}
              type="button"
              onClick={() => setSelectedFile(f.path)}
              className={cn(
                "flex w-full items-center gap-2 px-2 py-1.5 text-left text-[12px] rounded-md border-0 bg-transparent",
                selectedFile === f.path
                  ? "bg-(--bg-hover) text-(--text-primary)"
                  : "text-(--text-secondary) hover:bg-(--bg-hover)",
              )}
              title={f.path}
            >
              <span
                className={cn(
                  "shrink-0 text-[11px] font-mono w-[14px] text-center",
                  statusColors[f.status] || "",
                )}
              >
                {f.status}
              </span>
              <FileTypeIcon path={f.path} size="sm" />
              <span className="min-w-0 flex-1 truncate">{displayPath}</span>
            </button>
          );
        })}
      </div>

      {/* Diff content */}
      <div className="min-w-0 flex-1 overflow-auto rounded-md border border-(--border-default) bg-(--bg-secondary) text-xs">
        {patchForFile.patch ? (
          <PatchDiff
            className="block min-w-full"
            patch={patchForFile.patch}
            options={fileChangeDiffOptions(themeType, {
              partial: patchForFile.partial,
              patchLength: patchForFile.patch.length,
            })}
          />
        ) : (
          <div className="flex items-center justify-center h-full text-(--text-muted) text-[12px]">
            {t("gitDiffNoDiffAvailable")}
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Panel header */}
      {showHeader && (
        <div className="flex shrink-0 items-center justify-between gap-2 px-2 py-1.5">
          <span className="text-[12px] font-medium text-(--text-secondary)">
            {t("gitDiffTitle")}
          </span>
          {!String(projectCwd || "").trim() && (
            <span className="text-[11px] text-(--text-muted)">
              {t("gitDiffNoChanges")}
            </span>
          )}
        </div>
      )}
      {content}
    </div>
  );
}

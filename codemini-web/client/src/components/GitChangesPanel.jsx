import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { DiffPreview } from "./DiffPreview.jsx";
import { fetchGitDiff, gitAction } from "@/hooks/use-api";
import { FileTypeIcon } from "@/components/FileTypeIcon.jsx";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { ArrowClockwise, ArrowLeft, CaretDown, CaretUp, GitBranch, ListBullets, X } from "@/lib/icons";
import { GitConfirmation, GitCommit, GitMore, actionLabel } from "./GitControls.jsx";
import { GitFileList } from "./GitFileList.jsx";
import { patchLines } from "@/lib/code-diff.js";
import { gitHunks } from "../../../shared/git-hunks.js";
import "./git-review.css";
import { filePatch, preferredBase, rememberGitBase, savedGitBase } from "@/lib/git-review.js";
import { t } from "../../i18n/index.js";

const needsConfirmation = new Set(["discard", "switch", "create", "resolve", "push", "pull", "publish", "stash", "applyStash"]);

function GitPatch({ file, patch, disabled, run }) {
  const chunks = useMemo(() => gitHunks(file, patch), [file, patch]);
  const [limit, setLimit] = useState(20);
  if (!chunks.length) return <DiffPreview path={file.path} preview={patch} fillPanel embedded />;
  const action = file.staged ? "unstageHunk" : "stageHunk";
  return <>
    {chunks.slice(0, limit).map(({ body }, hunk) => (
      <div key={hunk}>
        <div className="git-hunk">
          <span className="truncate font-mono">{body.slice(0, body.indexOf("\n"))}</span>
          <button type="button" disabled={disabled} onClick={() => run({ action, path: file.path, hunk })}>
            {actionLabel(action)}
          </button>
        </div>
        <DiffPreview path={file.path} preview={body} fillPanel embedded />
      </div>
    ))}
    {chunks.length > limit && <button type="button" className="w-full py-2 text-xs text-muted-foreground hover:text-foreground"
      onClick={() => setLimit(n => n + 20)}>{t("gitMoreHunks").replace("{count}", chunks.length - limit)}</button>}
  </>;
}

export function GitChangesPanel({
  sessionId,
  projectCwd = "",
  showHeader = true,
  selectedFile: selectedFileProp,
  onSelectedFileChange,
  onGitChange,
  agentBusy,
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
  const fileTotal = useMemo(() => new Set(files.map(file => file.path)).size, [files]);
  const [failed, setFailed] = useState(false);
  const [showFiles, setShowFiles] = useState(true);
  const [group, setGroup] = useState("");
  const [pending, setPending] = useState(null);
  const [executing, setExecuting] = useState("");
  const [notice, setNotice] = useState(null);
  const scopeKey = JSON.stringify(["git-review-scope", projectCwd, sessionId]);
  const [scope, setScope] = useState(() => {
    try { return JSON.parse(sessionStorage.getItem(scopeKey)) || {}; } catch { return {}; }
  });
  const { base = "", includeWorking = false } = scope;
  function changeScope(next) {
    setScope(next);
    try { sessionStorage.setItem(scopeKey, JSON.stringify(next)); } catch { /* Optional preference. */ }
  }
  const [branchInfo, setBranchInfo] = useState({});
  const request = useRef(null);
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;

  const fetchDiff = useCallback(async (params) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    if (!projectCwd?.trim() && !sessionIdRef.current) return;
    setLoading(true);
    setFailed(false);
    try {
      const result = await fetchGitDiff(sessionIdRef.current, { ...params, signal: controller.signal });
      if (controller.signal.aborted) return;
      setData(result);
      setBranchInfo({ branches: result.branches, current: result.current, defaultBase: result.defaultBase });
      return result;
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [projectCwd]);
  const reload = useCallback(() => fetchDiff({ base, includeWorking }), [fetchDiff, base, includeWorking]);
  useEffect(() => {
    setData(null);
    reload();
    return () => request.current?.abort();
  }, [reload]);

  useEffect(() => {
    if (files.length && !files.some(file => file.path === selectedFile)) {
      setSelectedFile(files[0].path);
    }
  }, [files, selectedFile]);

  const selected = files.find(file => file.path === selectedFile && file.group === group)
    || files.find(file => file.path === selectedFile);
  function select(file) {
    setGroup(file.group);
    setSelectedFile(file.path);
  }
  const patchForFile = useMemo(() => filePatch(data, selectedFile, selected?.group), [data, selectedFile, selected?.group]);
  const counts = useMemo(() => {
    const lines = patchLines(patchForFile, selectedFile);
    return { added: lines.filter(l => l.kind === "added").length, removed: lines.filter(l => l.kind === "removed").length };
  }, [patchForFile, selectedFile]);

  const locked = !!executing || loading || !!pending;
  const disabled = locked || !sessionId || failed || !!agentBusy;
  const refreshAfterTurn = useRef(false);
  useEffect(() => {
    if (agentBusy) refreshAfterTurn.current = true;
    else if (refreshAfterTurn.current && !locked) {
      refreshAfterTurn.current = false;
      reload();
    }
  }, [agentBusy, locked, reload]);
  useEffect(() => {
    if (!notice || notice.error) return;
    const timer = setTimeout(() => setNotice(null), 3000);
    return () => clearTimeout(timer);
  }, [notice]);

  async function run(params) {
    if (!data?.version || executing || loading || failed || !sessionId || agentBusy) return false;
    if (!params.confirmed && needsConfirmation.has(params.action)) {
      setPending(params);
      return false;
    }
    setPending(null);
    setNotice(null);
    setExecuting(params.action);
    try {
      await gitAction(sessionId, data.version, params);
      if (!["stage", "unstage", "stageAll", "unstageAll"].includes(params.action)) {
        setNotice({ text: t("gitDone").replace("{action}", actionLabel(params.action)) });
      }
      return true;
    } catch (error) {
      setNotice({ error: true, text: error.code === "GIT_STALE" ? t("gitChanged")
        : error.code === "GIT_BUSY" ? t("gitBusy") : error.message });
      return false;
    } finally {
      onGitChange?.(sessionId, params.action);
      if (!request.current?.signal.aborted) await reload();
      setExecuting("");
    }
  }

  const preferred = preferredBase(branchInfo, savedGitBase(projectCwd));
  const branches = (branchInfo.branches || []).filter(name => name !== branchInfo.current);
  const fileIndex = files.indexOf(selected);
  const fileCount = t("gitDiffFileCount").replace("{{count}}", fileTotal);
  const listLabel = t(showFiles ? "gitHideFiles" : "gitShowFiles") + " · " + fileCount;
  const chooseBase = value => {
    setNotice(null);
    changeScope({ base: value, includeWorking });
    if (value) rememberGitBase(projectCwd, value);
  };

  const content = loading && !data ? (
    <div className="flex-1 flex items-center justify-center py-12 text-(--text-muted) text-[13px]">
      {t("gitDiffLoading")}
    </div>
  ) : failed || !files.length ? (
    <div role="status" className="flex flex-1 items-center justify-center text-[13px] text-muted-foreground">
      {t(failed ? (base ? "gitBaseFailed" : "gitDiffLoadFailed") : "gitDiffNoChanges")}
    </div>
  ) : (
    <div className="git-body">
      {showFiles && <GitFileList files={files} active={selected} onSelect={select} compare={!!base} disabled={disabled} run={run} />}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {fileIndex >= 0 && <div className="git-file-heading">
          {selected?.group && <span className="shrink-0 text-xs font-normal text-muted-foreground">
            {t(selected.group === "staged" ? "gitStaged" : selected.group === "changes" ? "gitChanges" : "gitConflicts")}
          </span>}
          <FileTypeIcon path={selectedFile} size="sm" />
          <span title={selectedFile} dir="rtl" className="min-w-0 truncate text-left"><bdi>{selectedFile}</bdi></span>
          {(counts.added > 0 || counts.removed > 0) && <span className="flex shrink-0 gap-1 font-mono text-[11px] font-normal">
            <span className="text-emerald-700 dark:text-emerald-400">+{counts.added}</span>
            <span className="text-red-600 dark:text-red-400">−{counts.removed}</span>
          </span>}
          <span className="ml-auto flex shrink-0 items-center text-xs font-normal tabular-nums text-muted-foreground">
            {files.length > 1 && !showFiles && <span>{fileIndex + 1} / {files.length}</span>}
            {files.length > 1 && <>
              <button type="button" className="rail-tool" title={t("gitPreviousFile")} aria-label={t("gitPreviousFile")}
                disabled={locked || !fileIndex} onClick={() => select(files[fileIndex - 1])}><CaretUp size={14} /></button>
              <button type="button" className="rail-tool" title={t("gitNextFile")} aria-label={t("gitNextFile")}
                disabled={locked || fileIndex === files.length - 1} onClick={() => select(files[fileIndex + 1])}><CaretDown size={14} /></button>
            </>}
          </span>
        </div>}
        <div key={JSON.stringify([selectedFile, selected?.group])} className="min-h-0 flex-1 overflow-auto">
          {selected?.previewSkipped ? (
            <p className="p-4 text-center text-xs text-muted-foreground">{t("gitPreviewSkipped")}</p>
          ) : patchForFile ? (
            <GitPatch file={selected} patch={patchForFile} disabled={disabled} run={run} />
          ) : (
            <p className="p-4 text-center text-xs text-muted-foreground">
              {files.some(file => file.path === selectedFile && file.status === "?") && t("gitDiffUntracked") + " · "}
              {t(selected?.group === "conflicts" ? "gitConflictHint" : "gitDiffNoDiffAvailable")}
            </p>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <div className="git-review @container flex min-h-0 flex-1 flex-col overflow-hidden" aria-busy={loading || !!executing}>
      <div className="git-toolbar">
        <div role="group" aria-label={t("gitDiffTitle")} className="git-scope">
          <button type="button" aria-pressed={!base} disabled={locked} onClick={() => chooseBase("")}>{t("gitWorking")}</button>
          <button type="button" aria-pressed={!!base} disabled={locked || !preferred}
            title={!preferred ? t("gitNoBase") : undefined} onClick={() => chooseBase(preferred)}>{t("gitCompare")}</button>
        </div>
        <div className="ml-auto flex min-w-0 items-center">
          {data && !failed && files.length > 0 && <>
            {showHeader && <span className="git-totals" title={fileCount}>
              <span className="text-emerald-700 dark:text-emerald-400">+{data.linesAdded}</span>
              <span className="text-red-600 dark:text-red-400">−{data.linesRemoved}</span>
            </span>}
            <button type="button" aria-label={listLabel} title={listLabel} className="rail-tool git-toggle-files" aria-expanded={showFiles}
              onClick={() => setShowFiles(value => !value)}><ListBullets size={15} />{fileTotal}</button>
          </>}
        </div>
        <button type="button" className="rail-tool" onClick={() => { setNotice(null); reload(); onGitChange?.(sessionId); }} disabled={locked}
          title={t("refresh")} aria-label={t("refresh")}>
          <ArrowClockwise size={15} className={loading || executing ? "motion-safe:animate-spin" : ""} />
        </button>
        {!base && data?.version && <GitMore data={data} disabled={disabled} run={run} />}
      </div>
      {!base && data?.version && <GitCommit key={JSON.stringify([data.root, data.current, sessionId])}
        sessionId={sessionId} data={data} disabled={disabled} run={run}
        onGenerationError={error => {
          setNotice(error ? { error: true, text: t(error.code === "GIT_STALE" ? "gitChanged"
            : error.code === "CONFIG_REQUIRED" ? "configRequired" : "gitGenerateFailed") } : null);
          if (error?.code === "GIT_STALE") reload();
        }} />}
      {pending && data && <GitConfirmation data={data} request={pending} onCancel={() => setPending(null)} onConfirm={run} />}
      {notice && <div className="git-result" role={notice.error ? "alert" : "status"}>
        <span>{notice.text}</span>
        <button type="button" className="rail-tool shrink-0" aria-label={t("close")} onClick={() => setNotice(null)}><X size={13} /></button>
      </div>}
      {base && <div className="git-compare-bar">
        <div className="flex min-w-0 flex-1 basis-44 items-center gap-1.5">
          <GitBranch size={14} className="shrink-0 text-muted-foreground" />
          <div className="min-w-0 max-w-[52%] [&_button]:h-7 [&_button]:gap-1 [&_button]:rounded-md [&_button]:border-0 [&_button]:bg-transparent [&_button]:px-1 [&_button]:text-xs [&_button]:shadow-none">
            <SearchableSelect value={base} disabled={locked} onChange={chooseBase}
              options={branches.map(name => ({ value: name, label: name }))}
              searchPlaceholder={t("gitBase")} emptyText={t("gitBranchEmpty")} />
          </div>
          <ArrowLeft size={13} className="shrink-0 text-muted-foreground" />
          <span className="truncate" title={branchInfo.current}>{branchInfo.current}</span>
        </div>
        <label className="flex h-7 items-center gap-1.5 text-(--text-secondary)">
          <input type="checkbox" disabled={locked} checked={includeWorking} onChange={event => changeScope({ base, includeWorking: event.target.checked })} />
          {t("gitIncludeWorking")}
        </label>
      </div>}
      {content}
    </div>
  );
}

import { FileSearch, PencilLine, Terminal, Wrench } from "lucide-react";
import { useState } from "react";
import { Archive, ArrowSquareOut, FolderOpen } from "@/lib/icons";
import { ToolCall } from "@/components/assistant-ui/elements/tool-call";
import { LinearRing, Spinner } from "@/components/ui/spinner";
import { FileTypeIcon } from "@/components/FileTypeIcon.jsx";
import { CodeBlockCopyButton } from "streamdown";
import { CodePreviewFrame } from "@/components/beautiful-ui/CodeBlockFrame.jsx";
import ReadToolPreview from "@/components/ReadToolPreview.jsx";
import { TodoCard } from "@/components/TodoList.jsx";
import { HtmlArtifactCard } from "@/components/HtmlArtifactCard.jsx";
import {
  requestFromToolCard,
  resultFromToolCard,
  UserInputCard,
} from "@/components/UserInputDialog.jsx";
import { useApp } from "@/context/app-context.jsx";
import { openWorkspaceFile } from "@/hooks/use-api.js";
import { shouldSuppressCrewTaskTodos } from "@/lib/crew-ui-state.js";
import {
  extractToolName,
  FILE_PATH_ARG_TOOLS,
  getConversationToolOutput,
  getFileToolMeta,
  getTodoToolItems,
  isHtmlArtifactCard,
  isRequestUserInputCard,
  isTodoToolCard,
  resolveToolHeaderParts,
} from "@/lib/tool-card-display.js";
import { shellIntent } from "@/lib/shell-intent.js";
import { t } from "../../i18n/index.js";
import { PatchDiff } from "@pierre/diffs/react";
import {
  fileChangeDiffOptions,
  toolMetaToFileChangeDiff,
} from "@/lib/file-change-preview.js";
import { usePatchThemeType } from "@/hooks/use-patch-theme.js";

function ReadToolOutput({ output, path }) {
  return (
    <ReadToolPreview output={output} path={String(path || "").replace(/:\d+(?:-\d+)?$/, "")} />
  );
}

function basename(pathText) {
  const value = String(pathText || "").replace(/\\/g, "/");
  return value.split("/").filter(Boolean).pop() || value;
}

function splitPathForDisplay(pathText) {
  const value = String(pathText || "");
  const normalized = value.replace(/\\/g, "/");
  const slashIndex = normalized.lastIndexOf("/");
  if (slashIndex < 0) return { dir: "", name: value };
  return {
    dir: normalized.slice(0, slashIndex + 1),
    name: normalized.slice(slashIndex + 1) || value,
  };
}

export function FilePreview({ meta }) {
  const themeType = usePatchThemeType();
  const prepared = toolMetaToFileChangeDiff({
    ...meta,
    diffPreview:
      meta?.diffPreview ||
      String(meta?.summary || "").split("\n").slice(1).join("\n"),
  });
  if (!prepared.patch) return null;
  const label = basename(meta?.path) || "diff";
  const stats = (
    <span className="inline-flex shrink-0 gap-2 tabular-nums">
      {meta?.added > 0 && <span className="text-(--accent-green)">+{meta.added}</span>}
      {meta?.removed > 0 && <span className="text-(--accent-red)">-{meta.removed}</span>}
    </span>
  );
  return (
    <CodePreviewFrame label={label} actions={stats} className="mt-1.5">
      <div className="max-h-[420px] overflow-auto text-xs">
        <PatchDiff
          className="block min-w-full"
          patch={prepared.patch}
          options={fileChangeDiffOptions(themeType, {
            partial: prepared.partial,
            patchLength: prepared.patch.length,
          })}
        />
      </div>
    </CodePreviewFrame>
  );
}

export function BackupNotice({ meta }) {
  if (!meta?.backupPath && !meta?.backupSkipped && !meta?.backupError)
    return null;
  const pathText = meta.backupRelativePath || meta.backupPath;
  const label = meta.backupReused
    ? t("backupReused")
    : meta.backupCreated
      ? t("backupCreated")
      : meta.backupSkipped
        ? t("backupSkipped")
        : t("backupReady");
  const detail = meta.backupError
    ? meta.backupError
    : pathText || meta.backupReason || "";
  return (
    <div className="mt-2 flex min-w-0 items-start gap-2 rounded-md border border-(--border-default) bg-(--bg-secondary) px-3 py-2 text-xs">
      <Archive size={14} className="mt-0.5 shrink-0 text-(--accent-blue)" />
      <div className="min-w-0 flex-1">
        <div className="font-medium text-(--text-primary)">{label}</div>
        {detail && (
          <div className="mt-0.5 truncate font-mono text-[11px] text-(--text-muted)">
            {detail}
          </div>
        )}
      </div>
    </div>
  );
}

function UserInputToolCard({ card }) {
  const result = resultFromToolCard(card);
  if (!result) return null;
  return <UserInputCard request={requestFromToolCard(card)} result={result} />;
}

function FileToolHeaderMeta({ fileMeta }) {
  const { dir, name } = splitPathForDisplay(fileMeta?.path);
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span
        className="flex min-w-0 items-center gap-1.5"
        title={fileMeta?.path}
      >
        <span className="flex min-w-0 shrink-0 max-w-full items-center gap-1.5 text-(--text-process-hover)">
          <FileTypeIcon path={fileMeta?.path} size="sm" />
          <span className="truncate">{name || "file"}</span>
        </span>
        {dir ? (
          <span className="process-file-directory min-w-0 truncate text-(--text-process-detail)">
            ({dir})
          </span>
        ) : null}
      </span>
      {fileMeta?.added > 0 && (
        <span className="shrink-0 font-mono text-xs text-(--accent-green)">
          +{fileMeta.added}
        </span>
      )}
      {fileMeta?.removed > 0 && (
        <span className="shrink-0 font-mono text-xs text-(--accent-red)">
          -{fileMeta.removed}
        </span>
      )}
      {fileMeta.backupPath && (
        <span className="inline-flex shrink-0 items-center gap-1">
          <Archive size={11} />
          {fileMeta.backupReused ? t("backupReusedShort") : t("backupShort")}
        </span>
      )}
    </span>
  );
}

export function ToolCard({
  card,
  defaultOpen = false,
  collapsible = true,
}) {
  const { state } = useApp();
  const suppressCrewTodos = shouldSuppressCrewTaskTodos({
    crewActive: Boolean(state.runtimeState?.crewActive),
  });
  const [open, setOpen] = useState(defaultOpen);
  const [fileAction, setFileAction] = useState("");
  const [fileActionError, setFileActionError] = useState("");
  const showDetails = !collapsible || open;
  const intent = showDetails ? null : shellIntent(card);
  const toolName = extractToolName(card.name);
  const isTasksTool = isTodoToolCard(card);
  const todoItems = isTasksTool
    ? getTodoToolItems(card.arguments, card.result)
    : [];
  if (isTasksTool) {
    if (suppressCrewTodos) return null;
    return (
      <TodoCard todos={todoItems} persistKey={card?.id || ""} />
    );
  }
  if (isRequestUserInputCard(card)) {
    return <UserInputToolCard card={card} />;
  }
  if (isHtmlArtifactCard(card)) {
    return <HtmlArtifactCard card={card} />;
  }
  const fileMeta = getFileToolMeta(
    toolName,
    card.arguments,
    card.result,
    card.summary,
    card.fileChange,
    card.resultMeta,
    card.fileChanges,
  );
  const {
    label: toolLabel,
    arg: toolArg,
    wrapArg,
  } = resolveToolHeaderParts(card, toolName, fileMeta);
  const shouldRenderFileArg =
    Boolean(fileMeta?.path) ||
    (wrapArg && FILE_PATH_ARG_TOOLS.has(toolName) && Boolean(toolArg));
  const filePath = String(fileMeta?.path || (shouldRenderFileArg ? toolArg : "")).trim();
  const canOpenFile =
    Boolean(filePath) &&
    card.status !== "running" &&
    card.status !== "blocked" &&
    toolName !== "delete";

  const handleFileAction = async (event, action) => {
    event.stopPropagation();
    if (!canOpenFile || fileAction) return;
    setFileActionError("");
    setFileAction(action);
    try {
      const result = await openWorkspaceFile(filePath, action);
      if (result?.error || result?.ok === false) {
        throw new Error(result?.message || t("openFileFailed"));
      }
    } catch (error) {
      setFileActionError(String(error?.message || t("openFileFailed")));
    } finally {
      setFileAction("");
    }
  };

  const hasFilePreview = Boolean(fileMeta);
  const conversationOutput = getConversationToolOutput(card, { hasFilePreview });
  const showBody = hasFilePreview || Boolean(conversationOutput);
  const fileDisplayMeta = fileMeta || (
    toolName === "read" && filePath ? { path: filePath } : null
  );

  const fileOutput = hasFilePreview || toolName === "read";
  const running = card.status === "running";
  const failed = card.status === "failed" || card.status === "error";
  const blocked = card.status === "blocked";
  const StepIcon = toolName === "read" ? FileSearch : fileDisplayMeta ? PencilLine
    : /shell|bash|exec|command/.test(toolName) ? Terminal : Wrench;
  const label = intent?.description || toolLabel;
  const query = fileDisplayMeta
    ? <FileToolHeaderMeta fileMeta={fileDisplayMeta} />
    : intent?.name || toolArg;
  const actions = canOpenFile && (
    <div
      className="flex h-6 shrink-0 items-center gap-0.5"
      role="group"
      aria-label={`${t("openFile")} / ${t("revealFile")}: ${basename(filePath)}`}
    >
      <button
        type="button"
        className="flex size-6 items-center justify-center rounded-md text-(--text-muted) opacity-80 transition-[background-color,color,opacity,transform] duration-100 hover:bg-(--bg-hover) hover:text-(--accent-blue) hover:opacity-100 active:scale-[0.94] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--accent-blue) disabled:cursor-wait disabled:opacity-40 motion-reduce:transform-none motion-reduce:transition-none"
        onClick={(event) => handleFileAction(event, "open")}
        aria-label={`${t("openFile")}: ${basename(filePath)}`}
        title={`${t("openFile")}: ${filePath}`}
        disabled={Boolean(fileAction)}
      >
        {fileAction === "open" ? (
          <LinearRing size="sm" />
        ) : (
          <ArrowSquareOut size={14} weight="bold" aria-hidden="true" />
        )}
      </button>
      <button
        type="button"
        className="flex size-6 items-center justify-center rounded-md text-(--text-muted) opacity-80 transition-[background-color,color,opacity,transform] duration-100 hover:bg-(--bg-hover) hover:text-(--accent-blue) hover:opacity-100 active:scale-[0.94] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--accent-blue) disabled:cursor-wait disabled:opacity-40 motion-reduce:transform-none motion-reduce:transition-none"
        onClick={(event) => handleFileAction(event, "reveal")}
        aria-label={`${t("revealFile")}: ${basename(filePath)}`}
        title={`${t("revealFile")}: ${filePath}`}
        disabled={Boolean(fileAction)}
      >
        {fileAction === "reveal" ? (
          <LinearRing size="sm" />
        ) : (
          <FolderOpen size={14} weight="bold" aria-hidden="true" />
        )}
      </button>
    </div>
  );

  return (
    <div className="codemini-disclosure msg-process-meta relative">
      <ToolCall
        className="min-w-0 max-w-none"
        label={label}
        activeLabel={label}
        query={query}
        icon={<StepIcon className="size-3.5" />}
        request={fileOutput ? undefined : toolArg}
        requestLabel={t("approvalFieldArguments")}
        resultLabel={t("toolOutput")}
        result={fileOutput ? undefined : conversationOutput}
        resultAction={conversationOutput && <CodeBlockCopyButton code={conversationOutput} title={t("copyCode")} />}
        collapsible={collapsible && showBody}
        open={showDetails}
        onOpenChange={setOpen}
        running={running}
        failed={failed}
        statusLabel={running ? undefined : t(blocked ? "toolBlocked" : failed ? "toolError" : "toolDone")}
        status={card.status === "running" ? (
          <Spinner className="loading-dots--tool" aria-label={t("toolRunning")} />
        ) : blocked ? (
          <span className="size-1.5 rounded-full bg-amber-400" title={t("toolBlocked")} />
        ) : undefined}
        actions={actions}
      >
        {showBody && fileOutput ? (
          <div className="codemini-tool-output-body">
            {hasFilePreview ? (
              <>
                <BackupNotice meta={fileMeta} />
                <FilePreview meta={fileMeta} />
              </>
            ) : (
              <ReadToolOutput output={conversationOutput} path={filePath} />
            )}
          </div>
        ) : null}
      </ToolCall>
      {fileActionError && (
        <div role="alert" className="mx-1 mb-1 rounded-md bg-(--accent-red-bg) px-2.5 py-2 text-xs text-(--accent-red)">
          {fileActionError}
        </div>
      )}
    </div>
  );
}

import { ThreadRow } from "@/components/assistant-ui/elements/thread-list";
import { useState, useEffect, useMemo, useRef } from "react";
import GlideMenu from "@/components/beautiful-ui/GlideMenu.jsx";
import { SidebarSessionSearch } from "@/components/SidebarSessionSearch.jsx";
import { rememberGitBase } from "@/lib/git-review.js";
import { SessionInteractionIcon, SessionInteractionLabel } from "@/components/SessionInteractionIndicator.jsx";
import {
  ArrowClockwise,
  Brain,
  CaretDown,
  CaretRight,
  Compass,
  Clock,
  Alarm,
  DotsThree,
  Folder,
  GearSix,
  GitBranch,
  GitBranchPlus,
  Globe,
  Hammer,
  Info,
  Lightning,
  MaskHappy,
  Monitor,
  Moon,
  Notebook,
  PencilSimple,
  PlugsConnected,
  Plus,
  SidebarSimple,
  Sun,
  Trash,
  User,
  X,
} from "@/lib/icons";
import { Separator } from "@/components/ui/separator";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { ConfirmDialog } from "@/components/ConfirmDialog.jsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { t, setLocale, getLocale } from "../../i18n/index.js";
import {
  ACTIVE_SESSION_STATUSES,
  activateProjectInList,
  buildVisibleProjectGroups,
  displaySessionTitle,
  isSidebarChatSessionActive,
  uniqueNormalizedProjectDirs,
} from "@/lib/session-ui-state.js";
import {
  buildProjectWorktreeSections,
  buildWorktreeParentMap,
  lookupProjectGitInfo,
} from "@/lib/sidebar-project-tree.js";
import {
  createGitWorktree,
  fetchGitBranches,
  fetchWebuiActiveProjects,
  patchWebuiActiveProject,
  removeGitWorktree,
  replaceWebuiActiveProjects,
} from "@/hooks/use-api.js";
import { normalizeProjectDirKey } from "../../../shared/project-key.js";

const GENERAL_PROJECT_MARKER = "__codemini_general__";
const PROJECT_SESSION_PREVIEW_LIMIT = 5;
const GENERAL_SESSION_PREVIEW_LIMIT = 10;
const LEGACY_PINNED_PROJECTS_KEY = "codemini-sidebar-pinned-projects";
const LEGACY_HIDDEN_PROJECTS_KEY = "codemini-sidebar-hidden-projects";
const PROJECTS_SECTION_OPEN_KEY = "codemini-sidebar-projects-open";
const CONVERSATIONS_SECTION_OPEN_KEY = "codemini-sidebar-conversations-open";

function readBooleanPreference(key, fallback = true) {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    return raw === "1" || raw === "true";
  } catch {
    return fallback;
  }
}

function writeBooleanPreference(key, value) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(key, value ? "1" : "0");
  } catch {
    // Ignore quota / private-mode failures.
  }
}

function readLegacySidebarKeys() {
  const pinned = readLegacyProjectKeys(LEGACY_PINNED_PROJECTS_KEY);
  const hidden = readLegacyProjectKeys(LEGACY_HIDDEN_PROJECTS_KEY);
  if (!pinned.length) return [];
  const hiddenSet = new Set(hidden);
  return pinned.filter((key) => !hiddenSet.has(key));
}

function readLegacyProjectKeys(key) {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((item) => typeof item === "string" && item)
      : [];
  } catch {
    return [];
  }
}

function clearLegacyProjectKeys() {
  if (typeof window === "undefined") return;
  localStorage.removeItem(LEGACY_PINNED_PROJECTS_KEY);
  localStorage.removeItem(LEGACY_HIDDEN_PROJECTS_KEY);
}

function getProjectKey(session) {
  const raw = session?.projectKey || session?.projectDir || "unknown";
  return normalizeProjectDirKey(raw) || "unknown";
}

/** Prefer a real filesystem path for open/chdir; key is only for grouping. */
function getProjectOpenPath(projectKey, projectSessions = []) {
  const fromSession = (Array.isArray(projectSessions) ? projectSessions : []).find(
    (session) =>
      !session?.isGeneral &&
      String(session?.projectDir || "").trim() &&
      String(session.projectDir).trim() !== "unknown",
  )?.projectDir;
  return String(fromSession || projectKey || "").trim();
}

function SidebarEmptyPlaceholder({ children, className }) {
  return (
    <Empty className={cn("items-start px-5 py-1.5 text-left", className)}>
      <EmptyDescription className="text-[12px] text-(--text-muted)">{children}</EmptyDescription>
    </Empty>
  );
}

function getProjectName(projectDir, isGeneral) {
  if (isGeneral) return t("generalChat");
  if (!projectDir || projectDir === "unknown") return t("unknownProject");
  return String(projectDir).split(/[/\\]/).filter(Boolean).pop() || projectDir;
}

function GitHubIcon({ size = 14, className, ...props }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="currentColor"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.09 3.29 9.4 7.86 10.93.58.1.79-.25.79-.56v-2.18c-3.2.69-3.87-1.36-3.87-1.36-.52-1.33-1.28-1.68-1.28-1.68-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.76 2.7 1.25 3.36.96.1-.75.4-1.25.73-1.54-2.55-.29-5.23-1.27-5.23-5.67 0-1.25.45-2.27 1.18-3.07-.12-.29-.51-1.46.11-3.03 0 0 .97-.31 3.16 1.17A10.98 10.98 0 0 1 12 6.07c.98 0 1.96.13 2.88.39 2.19-1.48 3.15-1.17 3.15-1.17.63 1.57.24 2.74.12 3.03.74.8 1.18 1.82 1.18 3.07 0 4.41-2.69 5.38-5.25 5.66.42.36.78 1.06.78 2.14v3.18c0 .31.21.67.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" />
    </svg>
  );
}

function OrcaSpinner({ size = 12, className }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width={size}
      height={size}
      fill="none"
      aria-hidden="true"
      className={cn("animate-spin shrink-0 text-(--accent-orange)", className)}
    >
      <circle
        cx="8"
        cy="8"
        r="5.5"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeDasharray="20 16"
      />
    </svg>
  );
}

function getSessionLabel(session) {
  return displaySessionTitle(
    session?.title ||
    session?.preview ||
    (session?.messageCount > 0
      ? `${session.messageCount} ${t("messages")}`
      : t("emptyChat"))
  );
}

function editableSessionTitle(session) {
  const title = String(session?.title || "").replace(/\s+/g, " ").trim();
  return title ? displaySessionTitle(title) : "";
}

function sessionTitleFailure(result, fallbackKey) {
  return /session is active/i.test(result?.message || "")
    ? t("sessionTitleBusy")
    : t(fallbackKey);
}

function SessionTitleDialog({
  session,
  open,
  onOpenChange,
  regenerating,
  onRegenerate,
  onRename,
}) {
  const inputRef = useRef(null);
  const [value, setValue] = useState("");
  const [feedback, setFeedback] = useState("");
  const [feedbackTone, setFeedbackTone] = useState("muted");
  const [saving, setSaving] = useState(false);
  const descriptionId = `session-title-${session?.id || "dialog"}`;
  const busy = saving || regenerating;

  useEffect(() => {
    if (!open) return;
    setValue(editableSessionTitle(session));
    setFeedback("");
    setFeedbackTone("muted");
    setSaving(false);
  }, [open, session?.id]);

  async function handleGenerate() {
    if (busy) return;
    setFeedbackTone("muted");
    setFeedback(t("generatingSessionTitle"));
    const result = await onRegenerate?.(session.id);
    if (!result?.title || result.error) {
      setFeedbackTone("alert");
      setFeedback(sessionTitleFailure(result, "titleRetryFailed"));
      return;
    }
    setValue(displaySessionTitle(result.title));
    if (result.unchanged) {
      setFeedbackTone("muted");
      setFeedback(t("titleUnchanged"));
      return;
    }
    setFeedback("");
  }

  async function handleSave(event) {
    event.preventDefault();
    const title = value.trim();
    if (!title || busy) return;
    setSaving(true);
    setFeedback("");
    const result = await onRename?.(session.id, title);
    setSaving(false);
    if (result?.error || !result?.title) {
      setFeedbackTone("alert");
      setFeedback(sessionTitleFailure(result, "titleSaveFailed"));
      return;
    }
    onOpenChange(false);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
    >
      <DialogContent
        className="sm:max-w-[420px]"
        data-compact="true"
        aria-describedby={descriptionId}
        onClick={(event) => event.stopPropagation()}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          inputRef.current?.focus();
          inputRef.current?.select();
        }}
      >
        <DialogHeader showCloseButton={!busy}>
          <DialogTitle>{t("sessionTitleDialogTitle")}</DialogTitle>
          <DialogDescription id={descriptionId}>
            {t("sessionTitleDialogDescription")}
          </DialogDescription>
        </DialogHeader>
        <form className="grid min-w-0 gap-4 pt-3" onSubmit={handleSave}>
          <Input
            ref={inputRef}
            value={value}
            aria-label={t("sessionTitleDialogTitle")}
            placeholder={t("sessionTitlePlaceholder")}
            maxLength={80}
            disabled={busy}
            onChange={(event) => {
              setValue(event.target.value);
              setFeedback("");
            }}
          />
          {feedback ? (
            <p
              role={feedbackTone === "alert" ? "alert" : "status"}
              className={cn(
                "text-xs",
                feedbackTone === "alert" ? "text-(--accent-red)" : "text-(--text-muted)",
              )}
            >
              {feedback}
            </p>
          ) : null}
          <DialogFooter className="flex-row flex-wrap items-center justify-between gap-2 sm:justify-between">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={handleGenerate}
            >
              {regenerating ? <Spinner className="size-3.5" /> : <ArrowClockwise size={14} />}
              {t("generateSessionTitleAction")}
            </Button>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => onOpenChange(false)}
              >
                {t("cancel")}
              </Button>
              <Button type="submit" disabled={busy || !value.trim()}>
                {t(saving ? "saving" : "save")}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function SessionTitle({ session, className }) {
  if (session?.titleGenerating) {
    return (
      <span className="flex min-w-0 flex-1 items-center" role="status" aria-label={t("generatingSessionTitle")}>
        <Skeleton className="h-3 w-[112px] max-w-[78%] rounded-full bg-(--bg-active)" />
      </span>
    );
  }
  const text = getSessionLabel(session);
  return (
    <span className={cn("truncate", className)} title={text}>
      {text}
    </span>
  );
}

function SessionActions({ session, regenerating, onRegenerate, onRename, onDelete, triggerClassName }) {
  const [open, setOpen] = useState(false);
  const [titleOpen, setTitleOpen] = useState(false);
  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            className={cn(
              "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-(--text-muted) opacity-0 hover:text-(--text-primary) group-hover:opacity-100 group-focus-within:opacity-100 focus:opacity-100 data-[state=open]:opacity-100",
              triggerClassName,
            )}
            onClick={(event) => event.stopPropagation()}
            aria-label={t("sessionActions")}
          >
            <DotsThree size={14} />
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          className="w-40 rounded-md p-1"
          onClick={(event) => event.stopPropagation()}
        >
          <button
            type="button"
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[13px] text-(--text-secondary) hover:bg-(--bg-hover) hover:text-(--text-primary)"
            onClick={() => {
              setOpen(false);
              setTitleOpen(true);
            }}
          >
            <PencilSimple size={14} />
            <span>{t("editSessionTitle")}</span>
          </button>
          <button
            type="button"
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[13px] text-(--accent-red) hover:bg-(--accent-red-bg)"
            onClick={() => onDelete(session)}
          >
            <X size={14} />
            <span>{t("deleteSession")}</span>
          </button>
        </PopoverContent>
      </Popover>
      <SessionTitleDialog
        session={session}
        open={titleOpen}
        onOpenChange={setTitleOpen}
        regenerating={regenerating}
        onRegenerate={onRegenerate}
        onRename={onRename}
      />
    </>
  );
}

function formatCompactRelativeTime(value) {
  const time = Date.parse(value || "");
  if (!Number.isFinite(time)) return "";
  const diffMs = Date.now() - time;
  if (diffMs < 60_000) return t("compactTimeNow");
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d`;
  return new Date(time).toLocaleDateString(undefined, {
    month: "numeric",
    day: "numeric",
  });
}

function ProjectSessionRow({
  session,
  currentSessionId,
  currentView,
  onSwitchSession,
  onSwitchView,
  onRegenerateSessionTitle,
  onRenameSessionTitle,
  onDeleteSession,
}) {
  const isRunning = ACTIVE_SESSION_STATUSES.has(session.runtimeStatus);
  const { interactionStatus } = session;
  const isSelected = isSidebarChatSessionActive(
    session.id,
    currentSessionId,
    currentView,
  );
  const compactTime = session.updatedAt
    ? formatCompactRelativeTime(session.updatedAt)
    : "";

  return (
    <ThreadRow active={isSelected}
      data-menu-row
      aria-disabled={session.scheduledStatus === "running"}
      title={
        session.scheduledStatus === "running"
          ? t("scheduledSessionRunningHint")
          : undefined
      }
      onClick={() => {
        if (session.scheduledStatus === "running") return;
        if (session.id !== currentSessionId) {
          onSwitchSession(session.id);
        } else if (currentView !== "chat") {
          onSwitchView?.("chat");
        }
      }}
    >
      {(interactionStatus || isRunning || (session.scheduledTask && session.needsAttention)) && (
        <span className="inline-flex size-3.5 shrink-0 items-center justify-center">
          {interactionStatus ? (
            <SessionInteractionIcon status={interactionStatus} />
          ) : isRunning ? (
            <OrcaSpinner size={11} />
          ) : session.scheduledTask && session.needsAttention ? (
            <Alarm
              size={12}
              className="text-(--accent-orange)"
              aria-label={t("scheduledTasks")}
            />
          ) : null}
        </span>
      )}
      <span className="flex min-w-0 flex-1 items-center gap-1">
        <SessionTitle
          session={session}
          className={cn(isSelected && "font-medium")}
        />
      </span>
      {interactionStatus && (
        <span className="shrink-0 text-[11px]">
          <SessionInteractionLabel status={interactionStatus} />
        </span>
      )}
      {session.scheduledTask && !session.needsAttention && (
        <span
          title={t(`scheduledStatus_${session.scheduledStatus}`)}
          className="shrink-0"
        >
          <Alarm
            size={12}
            className={cn(
              session.scheduledStatus === "running"
                ? "text-(--accent-blue)"
                : "text-(--text-muted)",
            )}
            aria-label={t("scheduledTasks")}
          />
        </span>
      )}
      <div className="relative flex shrink-0 items-center">
        {compactTime ? (
          <span className="shrink-0 font-mono text-[11px] tabular-nums text-(--text-muted) opacity-80 transition-opacity group-hover:opacity-0 group-focus-within:opacity-0 group-has-[[data-state=open]]:opacity-0">
            {compactTime}
          </span>
        ) : null}
        <SessionActions
          session={session}
          regenerating={Boolean(session.titleGenerating)}
          onRegenerate={onRegenerateSessionTitle}
          onRename={onRenameSessionTitle}
          onDelete={onDeleteSession}
          triggerClassName="absolute right-0 top-1/2 -translate-y-1/2"
        />
      </div>
    </ThreadRow>
  );
}

function formatRelativeTime(value) {
  const time = Date.parse(value || "");
  if (!Number.isFinite(time)) return "";
  const diffMs = Date.now() - time;
  if (diffMs < 60_000) return t("justNow");
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 60) return `${minutes}${t("minutesAgo")}`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}${t("hoursAgo")}`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}${t("daysAgo")}`;
  return new Date(time).toLocaleDateString(undefined, {
    month: "numeric",
    day: "numeric",
  });
}

export function Sidebar({
  sessions,
  sessionsLoading,
  sessionPages = {},
  onLoadMoreSessions,
  currentSessionId,
  onNewSession,
  onSwitchSession,
  onToggleTheme,
  onSetTheme,
  onOpenSettings,
  onOpenSkills,
  onOpenMcp,
  onOpenHooks,
  onOpenMemory,
  onOpenScrapbook,
  onOpenResearch,
  onOpenScheduledTasks,
  onOpenActivity,
  attentionCount,
  unreadActivity,
  onOpenSouls,
  onOpenAbout,
  gitBatch,
  versionInfo,
  onUpdate,
  updateStatus,
  currentView,
  onSwitchView,
  onOpenProject,
  onOpenProjectSelector,
  onRefreshSessions,
  onRegenerateSessionTitle,
  onRenameSessionTitle,
  onDeleteSession,
  onCollapseSidebar,
  hideHeader = false,
  currentProjectDir = "",
  isGeneral = false,
  activateProjectDir = "",
  activateProjectToken = 0,
}) {
  const [expandedProjects, setExpandedProjects] = useState(new Set());
  const [projectSessionLimits, setProjectSessionLimits] = useState({});
  const [worktreeSessionLimits, setWorktreeSessionLimits] = useState({});
  const [generalSessionLimit, setGeneralSessionLimit] = useState(
    GENERAL_SESSION_PREVIEW_LIMIT,
  );
  const [activeProjectDirs, setActiveProjectDirs] = useState([]);
  const [activeProjectsReady, setActiveProjectsReady] = useState(false);
  const [sessionsSnapshotReady, setSessionsSnapshotReady] = useState(false);
  const [showActiveProjectsEmpty, setShowActiveProjectsEmpty] = useState(false);
  const [pendingDelete, setPendingDelete] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [openProjectMenuKey, setOpenProjectMenuKey] = useState(null);
  const [openWorktreeMenuKey, setOpenWorktreeMenuKey] = useState(null);
  const [pendingRemoveActive, setPendingRemoveActive] = useState(null);
  const [removingFromActive, setRemovingFromActive] = useState(false);
  const [pendingCreateWorktree, setPendingCreateWorktree] = useState(null);
  const [worktreeNameInput, setWorktreeNameInput] = useState("");
  const [worktreeBranches, setWorktreeBranches] = useState([]);
  const [worktreeBaseBranch, setWorktreeBaseBranch] = useState("");
  const worktreeBranchRequest = useRef(0);
  const [loadingWorktreeBranches, setLoadingWorktreeBranches] = useState(false);
  const [creatingWorktree, setCreatingWorktree] = useState(false);
  const [createWorktreeError, setCreateWorktreeError] = useState("");
  const [pendingRemoveWorktree, setPendingRemoveWorktree] = useState(null);
  const [removeWorktreeDeleteBranch, setRemoveWorktreeDeleteBranch] = useState(false);
  const [removeWorktreeForce, setRemoveWorktreeForce] = useState(false);
  const [removeWorktreeNeedsForce, setRemoveWorktreeNeedsForce] = useState(false);
  const [removingWorktree, setRemovingWorktree] = useState(false);
  const [removeWorktreeError, setRemoveWorktreeError] = useState("");
  const [removeWorktreeBranchError, setRemoveWorktreeBranchError] = useState("");
  const [projectsSectionOpen, setProjectsSectionOpen] = useState(() =>
    readBooleanPreference(PROJECTS_SECTION_OPEN_KEY, true),
  );
  const [conversationsSectionOpen, setConversationsSectionOpen] = useState(() =>
    readBooleanPreference(CONVERSATIONS_SECTION_OPEN_KEY, true),
  );
  const sawSessionsLoadingRef = useRef(false);
  const [resolvedTheme, setResolvedTheme] = useState(() => {
    if (typeof document === "undefined") return "light";
    return document.documentElement.dataset.theme || "light";
  });
  const [themeMode, setThemeMode] = useState(() => {
    if (typeof window === "undefined") return "auto";
    return localStorage.getItem("codemini-theme") || "auto";
  });
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const remote = await fetchWebuiActiveProjects();
        if (cancelled) return;
        let active = Array.isArray(remote?.active) ? remote.active : [];
        const legacyActive = readLegacySidebarKeys();
        if (!active.length && legacyActive.length) {
          const migrated = await replaceWebuiActiveProjects(legacyActive);
          if (!cancelled && Array.isArray(migrated?.active)) {
            active = migrated.active;
          } else {
            active = legacyActive;
          }
          clearLegacyProjectKeys();
        }
        if (!cancelled) {
          setActiveProjectDirs((prev) =>
            prev.length
              ? uniqueNormalizedProjectDirs([...prev, ...active])
              : active,
          );
        }
      } catch {
        if (!cancelled) setActiveProjectDirs([]);
      } finally {
        if (!cancelled) setActiveProjectsReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!activateProjectToken || !activateProjectDir) return;
    const key = normalizeProjectDirKey(activateProjectDir);
    if (!key) return;
    setActiveProjectDirs((prev) => activateProjectInList(prev, key));
    setExpandedProjects((prev) => {
      if (prev.has(key)) return prev;
      const next = new Set(prev);
      next.add(key);
      return next;
    });
  }, [activateProjectDir, activateProjectToken]);

  // sessionsLoading starts as false before the first fetch. Only treat the
  // sessions snapshot as ready after a real load cycle completes, or once
  // sessions have already arrived from another startup path.
  useEffect(() => {
    if (sessionsLoading) {
      sawSessionsLoadingRef.current = true;
      return;
    }
    if (sawSessionsLoadingRef.current) {
      setSessionsSnapshotReady(true);
    }
  }, [sessionsLoading]);

  useEffect(() => {
    if (Array.isArray(sessions) && sessions.length > 0) {
      setSessionsSnapshotReady(true);
    }
  }, [sessions]);

  useEffect(() => {
    const mq =
      window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => {
      setResolvedTheme(document.documentElement.dataset.theme || "light");
      setThemeMode(localStorage.getItem("codemini-theme") || "auto");
    };
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    if (mq) mq.addEventListener("change", sync);
    return () => {
      observer.disconnect();
      if (mq) mq.removeEventListener("change", sync);
    };
  }, []);
  const isDark = resolvedTheme === "dark";

  const {
    allSessions,
    activeProjectKey,
    activeWorktreeKey,
    generalSessions,
    projectSessionsOnly,
    visibleProjectGroupEntries,
  } = useMemo(() => {
    const all = Array.isArray(sessions) ? sessions : [];
    const current = all.find((s) => s.id === currentSessionId);
    const general = [];
    const projectOnly = [];
    for (const session of all) {
      if (session.isGeneral) {
        general.push(session);
        continue;
      }
      if (Number(session.messageCount || 0) <= 0 && !session.scheduledStatus) continue;
      projectOnly.push(session);
    }
    const worktreeParentByKey = buildWorktreeParentMap(
      activeProjectDirs,
      gitBatch,
    );
    const entries = buildVisibleProjectGroups({
      sessions: all,
      activeProjectDirs,
      ready: activeProjectsReady,
      worktreeParentByKey,
    });
    const currentWorktreeKey = !isGeneral && currentProjectDir
      ? normalizeProjectDirKey(currentProjectDir)
      : current && !current.isGeneral
        ? getProjectKey(current)
        : null;
    const resolvedProjectKey = currentWorktreeKey
      ? worktreeParentByKey.get(currentWorktreeKey) ||
        (current?.groupKey && current.groupKey !== GENERAL_PROJECT_MARKER
          ? normalizeProjectDirKey(current.groupKey)
          : null) ||
        currentWorktreeKey
      : null;
    return {
      allSessions: all,
      activeProjectKey: resolvedProjectKey || null,
      activeWorktreeKey: currentWorktreeKey || null,
      generalSessions: general,
      projectSessionsOnly: projectOnly,
      visibleProjectGroupEntries: entries,
    };
  }, [
    sessions,
    currentSessionId,
    activeProjectDirs,
    activeProjectsReady,
    currentProjectDir,
    isGeneral,
    gitBatch,
  ]);

  const projectsAreaEmpty = visibleProjectGroupEntries.length === 0;
  const projectsAreaReady =
    activeProjectsReady && sessionsSnapshotReady && !sessionsLoading;

  useEffect(() => {
    // Hide the dashed empty hint while projects/sessions are still loading —
    // an empty list during boot does not mean there are no projects.
    if (!projectsAreaReady) {
      setShowActiveProjectsEmpty(false);
      return;
    }
    setShowActiveProjectsEmpty(projectsAreaEmpty);
  }, [projectsAreaReady, projectsAreaEmpty]);

  const toggleProject = (key) => {
    setExpandedProjects((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const requestRemoveFromActive = (projectKey) => {
    if (!projectKey || projectKey === "unknown") return;
    setOpenProjectMenuKey(null);
    const pending = {
      projectKey,
      label: getProjectName(projectKey),
    };
    // Open the confirm dialog after the popover unmounts so Radix does not
    // treat the same pointer event as an outside click and dismiss it.
    queueMicrotask(() => setPendingRemoveActive(pending));
  };

  const removeFromActive = async (projectKey) => {
    const targetKey = normalizeProjectDirKey(projectKey);
    setActiveProjectDirs((prev) =>
      prev.filter((key) => normalizeProjectDirKey(key) !== targetKey),
    );
    setExpandedProjects((prev) => {
      const matchKey = [...prev].find(
        (key) => normalizeProjectDirKey(key) === targetKey,
      );
      if (!matchKey) return prev;
      const next = new Set(prev);
      next.delete(matchKey);
      return next;
    });
    try {
      const storedKey =
        activeProjectDirs.find(
          (key) => normalizeProjectDirKey(key) === targetKey,
        ) || projectKey;
      await patchWebuiActiveProject("deactivate", storedKey);
    } catch {
      // Silently ignore API errors — the optimistic local update stands.
    }
    // Refresh sessions without re-fetching the active-project list,
    // which could race with the server and undo our optimistic update.
    await onRefreshSessions?.({ force: true });
  };

  const confirmRemoveFromActive = async () => {
    if (!pendingRemoveActive || removingFromActive) return;
    setRemovingFromActive(true);
    try {
      await removeFromActive(pendingRemoveActive.projectKey);
      setPendingRemoveActive(null);
    } finally {
      setRemovingFromActive(false);
    }
  };

  const loadMoreProjectSessions = async (projectKey, total) => {
    const currentLimit = projectSessionLimits[projectKey] || PROJECT_SESSION_PREVIEW_LIMIT;
    let added = 0;
    if (currentLimit + PROJECT_SESSION_PREVIEW_LIMIT > total && sessionPages[projectKey]?.hasMore) {
      added = await onLoadMoreSessions?.(projectKey);
      if (added == null) return;
    }
    setProjectSessionLimits((prev) => {
      const current = prev[projectKey] || PROJECT_SESSION_PREVIEW_LIMIT;
      return {
        ...prev,
        [projectKey]: Math.min(current + PROJECT_SESSION_PREVIEW_LIMIT, total + added),
      };
    });
  };

  const loadMoreGeneralSessions = async () => {
    let added = 0;
    if (generalSessionLimit + GENERAL_SESSION_PREVIEW_LIMIT > generalSessions.length && sessionPages[GENERAL_PROJECT_MARKER]?.hasMore) {
      added = await onLoadMoreSessions?.(GENERAL_PROJECT_MARKER);
      if (added == null) return;
    }
    setGeneralSessionLimit((current) =>
      Math.min(current + GENERAL_SESSION_PREVIEW_LIMIT, generalSessions.length + added),
    );
  };

  const openProjectNewSession = async (event, projectKey, projectSessions = []) => {
    event.stopPropagation();
    if (!projectKey || projectKey === "unknown") return;
    const openPath = getProjectOpenPath(projectKey, projectSessions);
    setExpandedProjects((prev) => {
      if (prev.has(projectKey)) return prev;
      const next = new Set(prev);
      next.add(projectKey);
      return next;
    });
    if (projectKey === activeWorktreeKey) {
      await onNewSession?.();
      return;
    }
    await onOpenProject?.(openPath, { view: "chat", newSession: true });
  };

  const openWorktreeSession = async (
    event,
    projectKey,
    worktree,
    { newSession = false } = {},
  ) => {
    event.stopPropagation();
    const targetPath = String(worktree?.path || "").trim();
    if (!targetPath) return;
    setExpandedProjects((prev) => {
      if (prev.has(projectKey)) return prev;
      const next = new Set(prev);
      next.add(projectKey);
      return next;
    });
    if (newSession && worktree.key === activeWorktreeKey) {
      await onNewSession?.();
      return;
    }
    await onOpenProject?.(targetPath, {
      view: "chat",
      newSession,
      activateProject: Boolean(worktree.isPrimary),
    });
  };

  const requestCreateWorktree = (
    event,
    projectKey,
    projectSessions = [],
    projectTree = null,
  ) => {
    event.stopPropagation();
    if (!projectKey || projectKey === "unknown") return;
    const projectDir =
      projectTree?.worktrees?.find((wt) => wt.isPrimary)?.path ||
      getProjectOpenPath(projectKey, projectSessions);
    const defaultBranch = projectTree?.branch || "";
    const checkedOutBranches = (projectTree?.worktrees || [])
      .map((wt) => wt?.branch)
      .filter(Boolean);
    setWorktreeNameInput("");
    setCreateWorktreeError("");
    setWorktreeBaseBranch(defaultBranch);
    setWorktreeBranches(defaultBranch ? [defaultBranch] : []);
    setLoadingWorktreeBranches(true);
    setPendingCreateWorktree({
      projectKey,
      projectDir,
      projectName: getProjectName(projectKey),
      baseBranch: defaultBranch,
      checkedOutBranches,
    });
    const requestId = ++worktreeBranchRequest.current;
    fetchGitBranches(projectDir)
      .then((res) => {
        if (requestId !== worktreeBranchRequest.current) return;
        const list = Array.isArray(res?.branches) ? res.branches : [];
        if (list.length > 0) {
          setWorktreeBranches(list);
          setWorktreeBaseBranch((prev) =>
            prev && list.includes(prev) ? prev : res?.current || list[0],
          );
        }
      })
      .catch(() => {})
      .finally(() => {
        if (requestId === worktreeBranchRequest.current) setLoadingWorktreeBranches(false);
      });
  };

  const previewWorktreeFolder = useMemo(() => {
    const cleaned = String(worktreeNameInput || "")
      .trim()
      .replace(/[\\/]+/g, "-")
      .replace(/[:*?"<>|\u0000-\u001f]+/g, "-")
      .replace(/\s+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^[.-]+|[.-]+$/g, "")
      .slice(0, 80);
    return cleaned && cleaned !== "." && cleaned !== ".." ? cleaned : "";
  }, [worktreeNameInput]);

  const worktreeBranchCollision = useMemo(() => {
    const trimmed = worktreeNameInput.trim();
    if (!trimmed || !pendingCreateWorktree) return "none";
    if ((pendingCreateWorktree.checkedOutBranches || []).includes(trimmed)) {
      return "in_use";
    }
    if (worktreeBranches.includes(trimmed)) {
      return "exists";
    }
    return "none";
  }, [worktreeNameInput, pendingCreateWorktree, worktreeBranches]);

  const confirmCreateWorktree = async (event) => {
    event?.preventDefault?.();
    if (!pendingCreateWorktree || creatingWorktree) return;
    const trimmedName = worktreeNameInput.trim();
    if (!trimmedName) {
      setCreateWorktreeError(t("createWorktreeNameRequired"));
      return;
    }
    if (worktreeBranchCollision === "in_use") {
      setCreateWorktreeError(
        t("createWorktreeBranchInUseError").replace("{{branch}}", trimmedName),
      );
      return;
    }
    setCreatingWorktree(true);
    setCreateWorktreeError("");
    const targetProject = pendingCreateWorktree;
    try {
      const result = await createGitWorktree({
        projectDir: targetProject.projectDir,
        name: trimmedName,
        baseRef: worktreeBranchCollision === "exists" ? "" : worktreeBaseBranch,
      });
      setPendingCreateWorktree(null);
      setWorktreeNameInput("");
      setExpandedProjects((prev) => {
        if (prev.has(targetProject.projectKey)) return prev;
        const next = new Set(prev);
        next.add(targetProject.projectKey);
        return next;
      });
      await onRefreshSessions?.({ force: true });
      if (result?.worktree?.path) {
        if (!result.existedBranch && worktreeBaseBranch) rememberGitBase(result.worktree.path, worktreeBaseBranch);
        await onOpenProject?.(result.worktree.path, {
          view: "chat",
          newSession: true,
          activateProject: false,
        });
        await onRefreshSessions?.({ force: true });
      }
    } catch (err) {
      setCreateWorktreeError(err?.message || t("createWorktreeFailed"));
    } finally {
      setCreatingWorktree(false);
    }
  };

  const requestRemoveWorktree = (projectKey, projectTree, worktree) => {
    if (!worktree || worktree.isPrimary || worktree.isCrew) return;
    setOpenWorktreeMenuKey(null);
    const primaryPath =
      projectTree?.worktrees?.find((wt) => wt.isPrimary)?.path || projectKey;
    const payload = {
      projectKey,
      projectDir: primaryPath,
      worktree,
    };
    setRemoveWorktreeDeleteBranch(false);
    setRemoveWorktreeForce(false);
    setRemoveWorktreeNeedsForce(false);
    setRemoveWorktreeError("");
    setRemoveWorktreeBranchError("");
    // Defer opening dialog until popover unmounts so Radix does not dismiss it.
    queueMicrotask(() => setPendingRemoveWorktree(payload));
  };

  const confirmRemoveWorktree = async () => {
    if (!pendingRemoveWorktree || removingWorktree || removeWorktreeBranchError) return;
    if (removeWorktreeNeedsForce && !removeWorktreeForce) return;
    setRemovingWorktree(true);
    setRemoveWorktreeError("");
    const { projectDir, worktree } = pendingRemoveWorktree;
    const wasActive = worktree.key === activeWorktreeKey;
    try {
      const result = await removeGitWorktree({
        projectDir,
        worktreePath: worktree.path,
        force: removeWorktreeForce,
        deleteBranch: removeWorktreeDeleteBranch,
      });
      if (result.branchDeleteError) {
        setRemoveWorktreeBranchError(result.branchDeleteError);
      } else {
        setPendingRemoveWorktree(null);
      }
      await onRefreshSessions?.({ force: true });
      if (wasActive && projectDir) {
        await onOpenProject?.(projectDir, {
          view: "chat",
          newSession: false,
          activateProject: true,
        });
      }
    } catch (err) {
      if (err?.dirty) {
        setRemoveWorktreeNeedsForce(true);
        setRemoveWorktreeError(t("removeWorktreeDirtyWarning"));
      } else {
        setRemoveWorktreeError(err?.message || t("removeWorktreeFailed"));
      }
    } finally {
      setRemovingWorktree(false);
    }
  };

  const loadMoreWorktreeSessions = async (worktreeKey, total, limit) => {
    if (limit + PROJECT_SESSION_PREVIEW_LIMIT > total && sessionPages[worktreeKey]?.hasMore) {
      const added = await onLoadMoreSessions?.(worktreeKey);
      if (added == null) return;
    }
    setWorktreeSessionLimits((prev) => {
      const current = prev[worktreeKey] || PROJECT_SESSION_PREVIEW_LIMIT;
      return {
        ...prev,
        [worktreeKey]: current + PROJECT_SESSION_PREVIEW_LIMIT,
      };
    });
  };

  const openGeneralNewSession = async () => {
    await onOpenProject?.(GENERAL_PROJECT_MARKER, {
      view: "chat",
      newSession: true,
    });
  };

  const confirmDeleteSession = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    const result = await onDeleteSession?.(pendingDelete.id);
    setDeleting(false);
    if (!result?.error) setPendingDelete(null);
  };

  return (
    <aside className="codemini-sidebar h-full w-full shrink-0 flex flex-col md:w-[248px]" aria-label={t("brand")}>
      <div className="shrink-0 px-2.5 pt-2.5">
        {!hideHeader ? <div className="mb-1.5 flex h-9 items-center gap-2 px-2">
          <img
            src="/logos/codemini_logo.png"
            alt=""
            className="size-7 shrink-0 rounded-[7px]"
            draggable={false}
          />
          <div className="min-w-0 flex-1 truncate text-[17px] font-semibold leading-5 text-(--text-primary)">
            {t("brand")}
          </div>
          {typeof onCollapseSidebar === "function" ? (
            <button
              type="button"
              className="hidden md:inline-flex size-7 shrink-0 items-center justify-center rounded-md border-0 bg-transparent text-(--text-muted) cursor-pointer hover:text-(--text-primary)"
              title={t("collapseSidebar")}
              aria-label={t("collapseSidebar")}
              onClick={onCollapseSidebar}
            >
              <SidebarSimple size={15} />
            </button>
          ) : null}
        </div> : null}
        <div className="codemini-sidebar-actions">
          {[
            { label: "newChat", Icon: Plus, onClick: openGeneralNewSession },
            { label: "scrapbook", Icon: Notebook, onClick: onOpenScrapbook, view: "scrapbook" },
            { label: "deepResearch", Icon: Compass, onClick: onOpenResearch, view: "research" },
            { label: "scheduledTasks", Icon: Clock, onClick: onOpenScheduledTasks, view: "scheduled-tasks" },
            { label: "skills", Icon: Hammer, onClick: onOpenSkills },
            { label: "mcp", Icon: PlugsConnected, onClick: onOpenMcp },
            { label: "hooks", Icon: Lightning, onClick: onOpenHooks },
            { label: "souls", Icon: MaskHappy, onClick: onOpenSouls },
            { label: "memory", Icon: Brain, onClick: onOpenMemory },
          ].map(({ label, Icon, onClick, view }) => (
            <button
              key={label}
              type="button"
              aria-current={view && currentView === view ? "page" : undefined}
              className="codemini-sidebar-action"
              onClick={onClick}
            >
              <Icon size={16} strokeWidth={1.8} aria-hidden="true" />
              <span>{t(label)}</span>
            </button>
          ))}
        </div>
        <Separator className="mx-2 my-2 bg-(--border-default)/40" />
      </div>

      <SidebarSessionSearch
        onOpenActivity={onOpenActivity}
        attentionCount={attentionCount}
        unreadActivity={unreadActivity}
        currentSessionId={currentSessionId}
        currentView={currentView}
        onPick={(sessionId) => {
          if (sessionId !== currentSessionId) onSwitchSession(sessionId);
          else if (currentView !== "chat") onSwitchView?.("chat");
        }}
      >
      <div
        className="flex-1 min-h-0 overflow-y-auto scroll-smooth"
        // style={{ scrollbarWidth: "thin" }}
      >
        {/* Scrollable project history */}
        <div className="flex items-center gap-1 px-2.5 pb-1.5">
          <button
            type="button"
            className="flex min-w-0 flex-1 items-center gap-1 rounded-md px-1.5 py-0.5 text-left hover:text-(--text-primary)"
            aria-expanded={projectsSectionOpen}
            title={
              projectsSectionOpen
                ? t("collapseProjectsSection")
                : t("expandProjectsSection")
            }
            onClick={() => {
              setProjectsSectionOpen((open) => {
                const next = !open;
                writeBooleanPreference(PROJECTS_SECTION_OPEN_KEY, next);
                return next;
              });
            }}
          >
            <span className="inline-flex size-3.5 shrink-0 items-center justify-center text-(--text-muted)">
              {projectsSectionOpen ? (
                <CaretDown size={12} />
              ) : (
                <CaretRight size={12} />
              )}
            </span>
            <span className="min-w-0 flex-1 text-[12px] font-medium text-(--text-muted)">
              {t("projects")}
            </span>
          </button>
          {!(projectsSectionOpen && showActiveProjectsEmpty) && (
            <button
              type="button"
              className="inline-flex size-6 shrink-0 items-center justify-center rounded-md border-0 bg-transparent text-(--text-muted) cursor-pointer hover:text-(--text-primary)"
              title={t("openProjectDialog")}
              aria-label={t("openProjectDialog")}
              onClick={() => onOpenProjectSelector?.()}
            >
              <Plus size={14} strokeWidth={2.1} />
            </button>
          )}
        </div>
        {projectsSectionOpen ? (
        <nav className="flex flex-col px-2.5 pb-1 gap-0.5">
          {showActiveProjectsEmpty && (
            <button
              type="button"
              onClick={() => onOpenProjectSelector?.()}
              className="mb-1 flex min-h-8 items-center gap-2 rounded-(--radius-control) px-5 text-[13px] text-(--text-secondary) hover:bg-(--control-hover) hover:text-(--text-primary)"
            >
              <Plus size={14} aria-hidden="true" />
              {t("openProjectDialog")}
            </button>
          )}
          {visibleProjectGroupEntries.map(([projectKey, projectSessions]) => {
            const isExpanded =
              expandedProjects.has(projectKey) ||
              visibleProjectGroupEntries.length === 1;
            const projectSessionLimit =
              projectSessionLimits[projectKey] || PROJECT_SESSION_PREVIEW_LIMIT;
            const git = lookupProjectGitInfo(
              gitBatch,
              projectKey,
              projectSessions,
            );
            const projectName = getProjectName(projectKey);
            const openPath = getProjectOpenPath(projectKey, projectSessions);
            const visibleProjectSessions = git?.isGit
              ? projectSessions
              : projectSessions.slice(0, projectSessionLimit);
            const projectTree = buildProjectWorktreeSections({
              projectKey,
              projectPath: openPath,
              projectName,
              git,
              sessions: visibleProjectSessions,
              currentSessionId,
              activeWorktreeKey,
              currentView,
            });
            const isActive = projectKey === activeProjectKey;
            const canCreateSession = projectKey !== "unknown";
            const menuOpen = openProjectMenuKey === projectKey;
            const hasMoreNonGitSessions =
              projectSessionLimit < projectSessions.length ||
              Boolean(sessionPages[projectKey]?.hasMore);
            const renderLoadMoreButton = (className) =>
              hasMoreNonGitSessions ? (
                <button
                  type="button"
                  data-menu-row
                  disabled={sessionPages[projectKey]?.loading}
                  className={cn(
                    "h-[26px] w-full rounded-md border-0 bg-transparent text-left text-[11.5px] font-medium text-(--text-muted) cursor-pointer hover:text-(--text-primary)",
                    className,
                  )}
                  onClick={() =>
                    loadMoreProjectSessions(projectKey, projectSessions.length)
                  }
                >
                  {sessionPages[projectKey]?.loading ? (
                    <Spinner className="size-3" />
                  ) : (
                    t(
                      sessionPages[projectKey]?.error
                        ? "loadMoreSessionsError"
                        : "showMoreSessions",
                    )
                  )}
                </button>
              ) : null;
            return (
              <div key={projectKey} className="mb-1.5 last:mb-0">
                <div
                  className={cn(
                    "group/proj w-full border-0 bg-transparent flex items-center gap-1 h-[30px] px-1.5 rounded-md text-left text-[13px] font-semibold tracking-[-0.01em]",
                    isActive
                      ? "text-(--text-primary)"
                      : "text-(--text-primary)/85 hover:text-(--text-primary)",
                  )}
                  title={projectKey === "unknown" ? "" : projectKey}
                >
                  <button
                    type="button"
                    className="min-w-0 flex-1 border-0 bg-transparent flex items-center gap-2 text-left text-inherit cursor-pointer"
                    onClick={() => toggleProject(projectKey)}
                  >
                    {git?.isGit ? (
                      <GitHubIcon
                        size={14}
                        className="shrink-0 text-(--accent-blue)"
                      />
                    ) : (
                      <Folder
                        size={14}
                        className="shrink-0 text-(--accent-orange)"
                      />
                    )}
                    <span className="truncate">{projectName}</span>
                    {!isExpanded && projectTree.isGit && projectTree.branch ? (
                      <span className="inline-flex min-w-0 max-w-[92px] items-center gap-0.5 rounded px-1 py-0.5 font-mono text-[10px] font-normal text-(--text-muted) opacity-85 group-hover/proj:hidden">
                        <GitBranch size={10} className="shrink-0" />
                        <span className="truncate">{projectTree.branch}</span>
                      </span>
                    ) : null}
                  </button>
                  <div
                    className={cn(
                      "shrink-0 items-center gap-0.5",
                      menuOpen
                        ? "flex"
                        : "hidden group-hover/proj:flex group-focus-within/proj:flex",
                    )}
                  >
                    {canCreateSession && (
                      <button
                        type="button"
                        className="inline-flex size-6 shrink-0 items-center justify-center rounded-md border-0 bg-transparent text-(--text-muted) cursor-pointer hover:bg-(--bg-hover) hover:text-(--text-primary)"
                        title={
                          projectTree.isGit
                            ? t("newWorktreeInProject")
                            : t("newSessionInProject")
                        }
                        aria-label={`${
                          projectTree.isGit
                            ? t("newWorktreeInProject")
                            : t("newSessionInProject")
                        } ${projectName}`}
                        onClick={(event) =>
                          projectTree.isGit
                            ? requestCreateWorktree(
                                event,
                                projectKey,
                                projectSessions,
                                projectTree,
                              )
                            : openProjectNewSession(
                                event,
                                projectKey,
                                projectSessions,
                              )
                        }
                      >
                        {projectTree.isGit ? (
                          <GitBranchPlus size={14} />
                        ) : (
                          <Plus size={14} strokeWidth={2.1} />
                        )}
                      </button>
                    )}
                    <Popover
                      open={menuOpen}
                      onOpenChange={(open) =>
                        setOpenProjectMenuKey(open ? projectKey : null)
                      }
                    >
                      <PopoverTrigger asChild>
                        <button
                          type="button"
                          className="inline-flex size-6 shrink-0 items-center justify-center rounded-md border-0 bg-transparent text-(--text-muted) cursor-pointer hover:bg-(--bg-hover) hover:text-(--text-primary)"
                          aria-label={t("projectActions")}
                          onClick={(event) => event.stopPropagation()}
                        >
                          <DotsThree size={14} />
                        </button>
                      </PopoverTrigger>
                      <PopoverContent
                        align="end"
                        className="w-44 rounded-md p-1"
                        onCloseAutoFocus={(event) => event.preventDefault()}
                        onClick={(event) => event.stopPropagation()}
                      >
                        <button
                          type="button"
                          className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[13px] text-(--text-secondary) transition-colors hover:bg-(--accent-red-bg) hover:text-(--accent-red)"
                          onPointerDown={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            requestRemoveFromActive(projectKey);
                          }}
                          onClick={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                          }}
                        >
                          <X size={14} className="shrink-0" />
                          <span>{t("removeActiveProject")}</span>
                        </button>
                      </PopoverContent>
                    </Popover>
                  </div>
                  {projectSessions.length > 0 && !menuOpen ? (
                    <span className="shrink-0 px-1 text-[11px] font-normal tabular-nums text-(--text-muted) group-hover/proj:hidden group-focus-within/proj:hidden">
                      {projectSessions.length}
                    </span>
                  ) : null}
                </div>
                {isExpanded && (
                  <div className="mt-1 flex flex-col gap-1.5 pl-1">
                    {projectTree.isGit ? (
                      <>
                        {projectTree.worktrees.map((worktree) => {
                          const wtMenuOpen = openWorktreeMenuKey === worktree.key;
                          const canRemoveWorktree =
                            !worktree.isPrimary && !worktree.isCrew;
                          const wtLimit =
                            worktreeSessionLimits[worktree.key] ||
                            PROJECT_SESSION_PREVIEW_LIMIT;
                          const visibleWtSessions = worktree.sessions.slice(
                            0,
                            wtLimit,
                          );
                          const wtPage = sessionPages[worktree.key];
                          const hasMoreWtSessions =
                            worktree.sessions.length > wtLimit || wtPage?.hasMore;
                          return (
                            <div
                              key={worktree.key}
                              data-active={worktree.isActive ? "true" : undefined}
                              className="codemini-worktree-card group/wt flex flex-col gap-0.5"
                            >
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  className="flex min-w-0 flex-1 items-center gap-1.5 border-0 bg-transparent p-0 text-left cursor-pointer"
                                  title={worktree.path}
                                  onClick={(event) =>
                                    openWorktreeSession(
                                      event,
                                      projectKey,
                                      worktree,
                                      {
                                        newSession: false,
                                      },
                                    )
                                  }
                                >
                                  <span className="inline-flex size-3.5 shrink-0 items-center justify-center">
                                    {worktree.hasRunning ? (
                                      <OrcaSpinner size={12} />
                                    ) : (
                                      <GitBranch
                                        size={12}
                                        className={cn(
                                          worktree.isActive
                                            ? "text-(--accent-orange)"
                                            : "text-(--text-muted)/80",
                                        )}
                                      />
                                    )}
                                  </span>
                                  <span className="truncate text-[12.5px] font-semibold leading-5 text-(--text-primary)">
                                    {worktree.title}
                                  </span>
                                  {worktree.isPrimary ? (
                                    <span
                                      className="codemini-wt-badge shrink-0"
                                      title={t("worktreePrimaryHint")}
                                    >
                                      {t("worktreePrimary")}
                                    </span>
                                  ) : worktree.isCrew ? (
                                    <span
                                      className="codemini-wt-badge codemini-wt-badge--crew shrink-0"
                                      title={t("worktreeCrewHint")}
                                    >
                                      {t("worktreeCrew")}
                                    </span>
                                  ) : null}
                                </button>
                                <div
                                  className={cn(
                                    "shrink-0 items-center gap-0.5 transition-opacity",
                                    wtMenuOpen
                                      ? "flex opacity-100"
                                      : "flex opacity-0 group-hover/wt:opacity-100 group-focus-within/wt:opacity-100",
                                  )}
                                >
                                  <button
                                    type="button"
                                    className="inline-flex size-5 shrink-0 items-center justify-center rounded border-0 bg-transparent text-(--text-muted) cursor-pointer hover:bg-(--bg-hover) hover:text-(--text-primary)"
                                    title={t("newSessionInWorktree")}
                                    aria-label={`${t("newSessionInWorktree")} ${worktree.title}`}
                                    onClick={(event) =>
                                      openWorktreeSession(
                                        event,
                                        projectKey,
                                        worktree,
                                        {
                                          newSession: true,
                                        },
                                      )
                                    }
                                  >
                                    <Plus size={12} strokeWidth={1.9} />
                                  </button>
                                  {canRemoveWorktree ? (
                                    <Popover
                                      open={wtMenuOpen}
                                      onOpenChange={(open) =>
                                        setOpenWorktreeMenuKey(
                                          open ? worktree.key : null,
                                        )
                                      }
                                    >
                                      <PopoverTrigger asChild>
                                        <button
                                          type="button"
                                          className="inline-flex size-5 shrink-0 items-center justify-center rounded border-0 bg-transparent text-(--text-muted) cursor-pointer hover:bg-(--bg-hover) hover:text-(--text-primary)"
                                          title={t("worktreeActions")}
                                          aria-label={`${t("worktreeActions")} ${worktree.title}`}
                                          onClick={(event) =>
                                            event.stopPropagation()
                                          }
                                        >
                                          <DotsThree size={13} />
                                        </button>
                                      </PopoverTrigger>
                                      <PopoverContent
                                        align="end"
                                        className="w-44 rounded-md p-1"
                                        onCloseAutoFocus={(event) =>
                                          event.preventDefault()
                                        }
                                        onClick={(event) =>
                                          event.stopPropagation()
                                        }
                                      >
                                        <button
                                          type="button"
                                          className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[13px] text-(--text-secondary) transition-colors hover:bg-(--accent-red-bg) hover:text-(--accent-red)"
                                          onPointerDown={(event) => {
                                            event.preventDefault();
                                            event.stopPropagation();
                                            requestRemoveWorktree(
                                              projectKey,
                                              projectTree,
                                              worktree,
                                            );
                                          }}
                                          onClick={(event) => {
                                            event.preventDefault();
                                            event.stopPropagation();
                                          }}
                                        >
                                          <Trash size={14} className="shrink-0" />
                                          <span>{t("removeWorktree")}</span>
                                        </button>
                                      </PopoverContent>
                                    </Popover>
                                  ) : null}
                                </div>
                              </div>
                              {worktree.branchLabel ? (
                                <div
                                  className="flex items-center gap-1 pl-[19px] text-[11px] leading-4 text-(--text-muted)"
                                  title={worktree.branchLabel}
                                >
                                  <span className="truncate font-mono">
                                    {worktree.branchLabel}
                                  </span>
                                </div>
                              ) : null}
                              {visibleWtSessions.length > 0 || hasMoreWtSessions ? (
                                <GlideMenu className="mt-1 flex flex-col gap-0.5 pl-1.5">
                                  {visibleWtSessions.map((session) => (
                                    <ProjectSessionRow
                                      key={session.id}
                                      session={session}
                                      currentSessionId={currentSessionId}
                                      currentView={currentView}
                                      onSwitchSession={onSwitchSession}
                                      onSwitchView={onSwitchView}
                                      onRegenerateSessionTitle={
                                        onRegenerateSessionTitle
                                      }
                                      onRenameSessionTitle={onRenameSessionTitle}
                                      onDeleteSession={setPendingDelete}
                                    />
                                  ))}
                                  {hasMoreWtSessions ? (
                                    <button
                                      type="button"
                                      data-menu-row
                                      disabled={wtPage?.loading}
                                      className="h-[26px] w-full rounded-md border-0 bg-transparent pl-[26px] pr-1.5 text-left text-[11.5px] font-medium text-(--text-muted) cursor-pointer hover:text-(--text-primary)"
                                      onClick={() =>
                                        loadMoreWorktreeSessions(
                                          worktree.key,
                                          worktree.sessions.length,
                                          wtLimit,
                                        )
                                      }
                                    >
                                      {wtPage?.loading ? <Spinner className="size-3" /> : t(
                                        wtPage?.error ? "loadMoreSessionsError" : "showMoreSessions",
                                      )}
                                    </button>
                                  ) : null}
                                </GlideMenu>
                              ) : (
                                <div className="pl-[19px] pt-0.5 text-[11.5px] leading-5 text-(--text-muted)/70">
                                  {worktree.isActive
                                    ? t("worktreeActiveEmpty")
                                    : t("worktreeEmptySessions")}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </>
                    ) : (
                      <GlideMenu className="flex flex-col gap-0.5 pl-1">
                        {projectTree.looseSessions.map((session) => (
                          <ProjectSessionRow
                            key={session.id}
                            session={session}
                            currentSessionId={currentSessionId}
                            currentView={currentView}
                            onSwitchSession={onSwitchSession}
                            onSwitchView={onSwitchView}
                            onRegenerateSessionTitle={onRegenerateSessionTitle}
                            onRenameSessionTitle={onRenameSessionTitle}
                            onDeleteSession={setPendingDelete}
                          />
                        ))}
                        {renderLoadMoreButton("pl-[26px] pr-1.5")}
                      </GlideMenu>
                    )}
                  </div>
                )}
              </div>
            );
          })}

          {sessionsLoading && allSessions.length === 0 && (
            <div className="px-3 py-4 text-center">
              <Spinner className="justify-center" />
            </div>
          )}
          {!sessionsLoading &&
            projectSessionsOnly.length === 0 &&
            generalSessions.length === 0 &&
            !showActiveProjectsEmpty && (
              <SidebarEmptyPlaceholder className="mb-1">
                {t("noSessions")}
              </SidebarEmptyPlaceholder>
            )}
        </nav>
        ) : null}

        <section className="px-2.5 pb-2">
          <Separator className="my-2 bg-transparent" />
          <div className="flex items-center gap-1 px-0.5 pb-1.5">
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-1 rounded-md px-1.5 py-0.5 text-left hover:text-(--text-primary)"
              aria-expanded={conversationsSectionOpen}
              title={
                conversationsSectionOpen
                  ? t("collapseConversationsSection")
                  : t("expandConversationsSection")
              }
              onClick={() => {
                setConversationsSectionOpen((open) => {
                  const next = !open;
                  writeBooleanPreference(CONVERSATIONS_SECTION_OPEN_KEY, next);
                  return next;
                });
              }}
            >
              <span className="inline-flex size-3.5 shrink-0 items-center justify-center text-(--text-muted)">
                {conversationsSectionOpen ? (
                  <CaretDown size={12} />
                ) : (
                  <CaretRight size={12} />
                )}
              </span>
              <span className="min-w-0 flex-1 text-[12px] font-medium text-(--text-muted)">
                {t("conversations")}
              </span>
            </button>
            <button
              type="button"
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-md border-0 bg-transparent text-(--text-muted) cursor-pointer hover:text-(--text-primary)"
              title={t("newChat")}
              aria-label={t("newChat")}
              onClick={openGeneralNewSession}
            >
              <Plus size={14} strokeWidth={1.9} />
            </button>
          </div>

          {conversationsSectionOpen ? (
          <GlideMenu className="flex flex-col gap-1">
            {sessionsLoading && generalSessions.length === 0 && (
              <div className="flex h-[34px] items-center justify-center px-3 text-(--text-muted)">
                <Spinner />
              </div>
            )}
            {generalSessions.slice(0, generalSessionLimit).map((session) => {
              const { interactionStatus } = session;
              const active = isSidebarChatSessionActive(
                session.id,
                currentSessionId,
                currentView,
              );
              return (
                <ThreadRow active={active}
                  key={session.id}
                  data-menu-row
                  aria-disabled={session.scheduledStatus === 'running'}
                  title={session.scheduledStatus === 'running' ? t('scheduledSessionRunningHint') : undefined}
                  onClick={() => {
                    if (session.scheduledStatus === 'running') return;
                    if (session.id !== currentSessionId) {
                      onSwitchSession(session.id);
                    } else if (currentView !== "chat") {
                      onSwitchView?.("chat");
                    }
                  }}
                >
                  <span className="flex min-w-0 flex-1 items-center gap-1.5">
                    {interactionStatus ? (
                      <SessionInteractionIcon status={interactionStatus} />
                    ) : ACTIVE_SESSION_STATUSES.has(session.runtimeStatus) ? (
                      <Spinner className="size-3 shrink-0" />
                    ) : null}
                    <SessionTitle session={session} className="font-medium" />
                  </span>
                  {interactionStatus && (
                    <span className="shrink-0 text-[11px]">
                      <SessionInteractionLabel status={interactionStatus} />
                    </span>
                  )}
                  {session.scheduledTask && <span title={t(`scheduledStatus_${session.scheduledStatus}`)}><Alarm size={14} className={cn('shrink-0', session.needsAttention ? 'text-(--accent-orange)' : session.scheduledStatus === 'running' ? 'text-(--accent-blue)' : 'text-(--text-muted)')} aria-label={t('scheduledTasks')} /></span>}
                  {session.updatedAt && !interactionStatus && (
                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-(--text-muted)">
                      {formatRelativeTime(session.updatedAt)}
                    </span>
                  )}
                  <SessionActions
                    session={session}
                    regenerating={Boolean(session.titleGenerating)}
                    onRegenerate={onRegenerateSessionTitle}
                    onRename={onRenameSessionTitle}
                    onDelete={setPendingDelete}
                  />
                </ThreadRow>
              );
            })}
            {(generalSessionLimit < generalSessions.length || sessionPages[GENERAL_PROJECT_MARKER]?.hasMore) && (
              <button
                type="button"
                disabled={sessionPages[GENERAL_PROJECT_MARKER]?.loading}
                className="h-[28px] rounded-md border-0 bg-transparent px-2 text-left text-[12px] font-medium text-(--text-muted) hover:text-(--text-primary)"
                onClick={loadMoreGeneralSessions}
              >
                {sessionPages[GENERAL_PROJECT_MARKER]?.loading ? <Spinner /> : t(sessionPages[GENERAL_PROJECT_MARKER]?.error ? "loadMoreSessionsError" : "showMoreSessions")}
              </button>
            )}
            {!sessionsLoading && generalSessions.length === 0 && (
              <button
                type="button"
                onClick={openGeneralNewSession}
                className="h-[34px] rounded-lg border-0 bg-transparent px-2 text-left text-[13px] text-(--text-muted) hover:text-(--text-primary)"
              >
                {t("noConversations")}
              </button>
            )}
          </GlideMenu>
          ) : null}
        </section>
      </div>

      </SidebarSessionSearch>

      {/* Footer */}

      <div className="mt-auto px-2.5 py-2 flex flex-col gap-0">
        <Separator className="my-2 bg-transparent" />
        {versionInfo?.latest && versionInfo.latest !== versionInfo.current && (
          <button
            className="w-full border-0 bg-(--bg-tertiary) rounded-md mb-2 px-2.5 py-1.5 cursor-pointer text-[11px] text-(--text-secondary) hover:text-(--text-primary) flex items-center justify-center gap-1.5"
            onClick={updateStatus === "updating" ? undefined : onUpdate}
            disabled={updateStatus === "updating"}
          >
            {updateStatus === "updating" ? (
              <>{t("updating")}</>
            ) : updateStatus === "done" ? (
              <>{t("updatedRestart")}</>
            ) : (
              <>{t("updateAvailable")}</>
            )}
          </button>
        )}
        <div className="flex items-center justify-center gap-1">
          <button
            className="border-0 bg-transparent inline-flex items-center justify-center size-8 rounded-lg cursor-pointer hover:text-(--text-primary) text-(--text-secondary)"
            onClick={onOpenAbout}
            title={t("about")}
            aria-label={t("about")}
          >
            <Info size={15} strokeWidth={1.8} />
          </button>
          <a
            href="https://github.com/havingautism/Codemini-CLI"
            target="_blank"
            rel="noreferrer"
            className="border-0 bg-transparent inline-flex items-center justify-center size-8 rounded-lg cursor-pointer hover:text-(--text-primary) text-(--text-secondary)"
            title={t("projectRepository")}
            aria-label={t("projectRepository")}
          >
            <GitHubIcon size={15} />
          </a>
          <Popover>
            <PopoverTrigger asChild>
              <button
                className="border-0 bg-transparent inline-flex items-center justify-center size-8 rounded-lg cursor-pointer hover:text-(--text-primary) text-(--text-secondary)"
                title={t("switchLanguage")}
                aria-label={t("switchLanguage")}
              >
                <Globe size={15} strokeWidth={1.8} />
              </button>
            </PopoverTrigger>
            <PopoverContent
              align="center"
              side="top"
              className="flex w-30 flex-col gap-1 rounded-md p-1"
            >
              {["zh", "en"].map((locale) => (
                <button
                  key={locale}
                  type="button"
                  className={cn(
                    "w-full rounded-md px-2.5 py-1.5 text-left text-[13px] text-(--text-secondary) hover:bg-(--bg-hover) hover:text-(--text-primary)",
                    getLocale() === locale &&
                      "bg-(--selected-bg) font-medium text-(--text-primary) hover:bg-(--selected-bg)",
                  )}
                  onClick={() => {
                    if (getLocale() !== locale) {
                      setLocale(locale);
                      window.location.reload();
                    }
                  }}
                >
                  {locale === "zh" ? "中文" : "English"}
                </button>
              ))}
            </PopoverContent>
          </Popover>
          <Popover>
            <PopoverTrigger asChild>
              <button
                className="border-0 bg-transparent inline-flex items-center justify-center size-8 rounded-lg cursor-pointer hover:text-(--text-primary) text-(--text-secondary)"
                title={t("switchTheme")}
                aria-label={t("switchTheme")}
              >
                {isDark ? (
                  <Moon size={15} strokeWidth={1.8} />
                ) : (
                  <Sun size={15} strokeWidth={1.8} />
                )}
              </button>
            </PopoverTrigger>
            <PopoverContent
              align="center"
              side="top"
              className="flex w-40 flex-col gap-1 rounded-md p-1"
            >
              {[
                { mode: "light", icon: Sun, label: t("lightMode") },
                { mode: "dark", icon: Moon, label: t("darkMode") },
                { mode: "auto", icon: Monitor, label: t("autoModeTheme") },
              ].map(({ mode, icon: Icon, label }) => (
                <button
                  key={mode}
                  type="button"
                  className={cn(
                    "flex w-full items-center gap-1.5 rounded-md px-2.5 py-1.5 text-left text-[13px] text-(--text-secondary) hover:bg-(--bg-hover) hover:text-(--text-primary)",
                    themeMode === mode &&
                      "bg-(--selected-bg) font-medium text-(--text-primary) hover:bg-(--selected-bg)",
                  )}
                  onClick={() => onSetTheme(mode)}
                >
                  <Icon size={13} strokeWidth={1.8} />
                  <span>{label}</span>
                </button>
              ))}
            </PopoverContent>
          </Popover>
          <button
            className="border-0 bg-transparent inline-flex items-center justify-center size-8 rounded-lg cursor-pointer hover:text-(--text-primary) text-(--text-secondary)"
            onClick={onOpenSettings}
            title={t("settings")}
            aria-label={t("settings")}
          >
            <GearSix size={15} />
          </button>
        </div>
      </div>
      <ConfirmDialog
        open={!!pendingDelete}
        title={t("deleteSessionConfirm")}
        description={
          pendingDelete
            ? t("deleteSessionDescription").replace(
                "{{session}}",
                pendingDelete.title ||
                  pendingDelete.preview ||
                  pendingDelete.id ||
                  "",
              )
            : ""
        }
        loading={deleting}
        onOpenChange={(open) => !open && setPendingDelete(null)}
        onConfirm={confirmDeleteSession}
      />
      <ConfirmDialog
        open={!!pendingRemoveActive}
        title={t("removeActiveProjectConfirm")}
        description={
          pendingRemoveActive
            ? t("removeActiveProjectDescription").replace(
                "{{project}}",
                pendingRemoveActive.label || pendingRemoveActive.projectKey,
              )
            : ""
        }
        confirmLabel={t("removeActiveProject")}
        loadingLabel={t("removingFromActive")}
        loading={removingFromActive}
        onOpenChange={(open) =>
          !open && !removingFromActive && setPendingRemoveActive(null)
        }
        onConfirm={confirmRemoveFromActive}
      />
      <Dialog
        open={!!pendingCreateWorktree}
        onOpenChange={(open) => {
          if (!open && !creatingWorktree) {
            setPendingCreateWorktree(null);
            setCreateWorktreeError("");
          }
        }}
      >
        <DialogContent
          className="sm:max-w-[420px] gap-3"
          data-compact="true"
        >
          <DialogHeader showCloseButton={!creatingWorktree}>
            <DialogTitle>{t("createWorktreeTitle")}</DialogTitle>
            <DialogDescription className="text-[13px] leading-5">
              {pendingCreateWorktree
                ? t("createWorktreeDescription").replace(
                    "{{project}}",
                    pendingCreateWorktree.projectName,
                  )
                : ""}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={confirmCreateWorktree} className="flex flex-col gap-4">
            <div className="flex flex-col gap-3">
              <div className="form-field-stack">
                <Label htmlFor="codemini-create-worktree-name" className="text-[12.5px]">
                  {t("createWorktreeNameLabel")}
                </Label>
                <Input
                  id="codemini-create-worktree-name"
                  autoFocus
                  autoComplete="off"
                  spellCheck={false}
                  disabled={creatingWorktree}
                  placeholder={t("createWorktreeNamePlaceholder")}
                  value={worktreeNameInput}
                  onChange={(event) => {
                    setWorktreeNameInput(event.target.value);
                    if (createWorktreeError) setCreateWorktreeError("");
                  }}
                />
                {worktreeBranchCollision === "in_use" ? (
                  <p className="text-[12px] text-(--accent-red) leading-5">
                    {t("createWorktreeBranchInUseError").replace(
                      "{{branch}}",
                      worktreeNameInput.trim(),
                    )}
                  </p>
                ) : worktreeBranchCollision === "exists" ? (
                  <p className="text-[12px] text-(--accent-orange) leading-5">
                    {t("createWorktreeBranchExistsHint").replace(
                      "{{branch}}",
                      worktreeNameInput.trim(),
                    )}
                  </p>
                ) : null}
                {previewWorktreeFolder && worktreeBranchCollision !== "in_use" ? (
                  <div className="flex items-center gap-1 text-[11.5px] text-(--text-muted) truncate">
                    <span className="shrink-0">{t("createWorktreePathPreview")}</span>
                    <code className="truncate font-mono text-[11px] text-(--text-secondary)">
                      .codemini/worktrees/{previewWorktreeFolder}
                    </code>
                  </div>
                ) : null}
              </div>

              {worktreeBranchCollision !== "exists" &&
              worktreeBranches.length > 0 ? (
                <div className="form-field-stack">
                  <Label className="text-[12.5px]">
                    {t("createWorktreeBaseBranchLabel")}
                  </Label>
                  <Select
                    value={worktreeBaseBranch}
                    onValueChange={setWorktreeBaseBranch}
                    disabled={creatingWorktree || loadingWorktreeBranches}
                  >
                    <SelectTrigger className="w-full font-mono text-[12.5px]">
                      <SelectValue
                        placeholder={t("createWorktreeBaseBranchPlaceholder")}
                      />
                    </SelectTrigger>
                    <SelectContent position="popper">
                      {worktreeBranches.map((branch) => (
                        <SelectItem
                          key={branch}
                          value={branch}
                          className="font-mono text-[12.5px]"
                        >
                          {branch}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : null}

              {createWorktreeError ? (
                <p className="text-[12px] text-(--accent-red) leading-5">
                  {createWorktreeError}
                </p>
              ) : null}
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={creatingWorktree}
                onClick={() => {
                  setPendingCreateWorktree(null);
                  setCreateWorktreeError("");
                }}
              >
                {t("cancel")}
              </Button>
              <Button
                type="submit"
                disabled={
                  creatingWorktree ||
                  !worktreeNameInput.trim() ||
                  worktreeBranchCollision === "in_use"
                }
              >
                {creatingWorktree ? (
                  <>
                    <Spinner data-icon="inline-start" />
                    {t("createWorktreeCreating")}
                  </>
                ) : (
                  t("createWorktreeConfirm")
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!pendingRemoveWorktree}
        onOpenChange={(open) => {
          if (!open && !removingWorktree) {
            setPendingRemoveWorktree(null);
            setRemoveWorktreeError("");
          }
        }}
      >
        <DialogContent
          className="sm:max-w-[400px] gap-3"
          data-compact="true"
        >
          <DialogHeader showCloseButton={!removingWorktree}>
            <DialogTitle>
              {t(removeWorktreeBranchError ? "worktreeRemovedTitle" : "removeWorktreeTitle")}
            </DialogTitle>
            <DialogDescription className="text-[13px] leading-5">
              {removeWorktreeBranchError ? t("worktreeBranchKept") : pendingRemoveWorktree
                ? pendingRemoveWorktree.worktree?.branch
                  ? t("removeWorktreeDescription")
                      .replace(
                        "{{worktree}}",
                        pendingRemoveWorktree.worktree.title || "",
                      )
                      .replace(
                        "{{branch}}",
                        pendingRemoveWorktree.worktree.branch,
                      )
                  : t("removeWorktreeDescriptionNoBranch").replace(
                      "{{worktree}}",
                      pendingRemoveWorktree.worktree?.title || "",
                    )
                : ""}
            </DialogDescription>
          </DialogHeader>
          {removeWorktreeBranchError && (
            <p role="status" className="text-[12px] text-(--text-secondary) leading-5 whitespace-pre-line">
              {removeWorktreeBranchError}
            </p>
          )}
          {!removeWorktreeBranchError && (
          <div className="flex flex-col gap-3">
            {pendingRemoveWorktree?.worktree?.branch ? (
              <label className="flex items-center gap-2 text-[12.5px] text-(--text-secondary) cursor-pointer select-none">
                <Checkbox
                  checked={removeWorktreeDeleteBranch}
                  disabled={removingWorktree}
                  onCheckedChange={(checked) =>
                    setRemoveWorktreeDeleteBranch(checked === true)
                  }
                />
                <span className="truncate">
                  {t("removeWorktreeDeleteBranch").replace(
                    "{{branch}}",
                    pendingRemoveWorktree.worktree.branch,
                  )}
                </span>
              </label>
            ) : null}
            {removeWorktreeError ? (
              <p className="text-[12px] text-(--accent-red) leading-5">
                {removeWorktreeError}
              </p>
            ) : null}
            {removeWorktreeNeedsForce ? (
              <label className="flex items-center gap-2 text-[12.5px] font-medium text-(--accent-red) cursor-pointer select-none">
                <Checkbox
                  checked={removeWorktreeForce}
                  disabled={removingWorktree}
                  onCheckedChange={(checked) =>
                    setRemoveWorktreeForce(checked === true)
                  }
                />
                <span>{t("removeWorktreeForceConfirm")}</span>
              </label>
            ) : null}
          </div>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={removingWorktree}
              onClick={() => {
                setPendingRemoveWorktree(null);
                setRemoveWorktreeError("");
              }}
            >
              {t(removeWorktreeBranchError ? "close" : "cancel")}
            </Button>
            {!removeWorktreeBranchError && (
            <Button
              type="button"
              variant="destructive"
              disabled={
                removingWorktree ||
                (removeWorktreeNeedsForce && !removeWorktreeForce)
              }
              onClick={confirmRemoveWorktree}
            >
              {removingWorktree ? (
                <>
                  <Spinner data-icon="inline-start" />
                  {t("removeWorktreeRemoving")}
                </>
              ) : (
                t("removeWorktreeConfirm")
              )}
            </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </aside>
  );
}

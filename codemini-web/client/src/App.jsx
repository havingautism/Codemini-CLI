import React, {
  Component,
  Suspense,
  lazy,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { installScrollEdgeObserver } from "@/lib/scroll-fade.js";
import { createRoot } from "react-dom/client";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AppProvider, useApp } from "@/context/app-context.jsx";
import { useGitWorkspace } from "@/hooks/use-git-workspace.js";
import { useActivity } from "@/hooks/use-activity.js";
import { getLocale, t } from "../i18n/index.js";
import { Sidebar } from "@/components/Sidebar.jsx";
import { ChatPanel } from "@/components/ChatPanel.jsx";
import { ApprovalCard } from "@/components/ApprovalDialog.jsx";
import { ComposerActionDock } from "@/components/ComposerActionDock.jsx";
import { UserInputCard } from "@/components/UserInputDialog.jsx";
import { InputBar } from "@/components/InputBar.jsx";
import { createComposerDraftStore } from "@/lib/composer-drafts.js";
import { StatusBar } from "@/components/StatusBar.jsx";
import { ReflectApprovalDialog } from "@/components/ReflectApprovalDialog.jsx";
import { DreamDialog } from "@/components/DreamDialog.jsx";
import { SpecApprovalDialog } from "@/components/SpecApprovalDialog.jsx";
import { RuntimeActivityStrip } from "@/components/RuntimeActivityStrip.jsx";
import { CrewProgressDock } from "@/components/CrewProgressDock.jsx";
import { cancelCrewWorker, closeTerminalSession, fetchAgentTerminals } from "@/hooks/use-api.js";
import { SessionPanel } from "@/components/SessionPanel.jsx";
import { findDockedGoal } from "@/lib/goal-display.js";
import { findLiveTodoDock } from "@/lib/live-todo-dock.js";
import { interactiveRequestForSession } from "@/lib/session-ui-state.js";
import { scheduledAttentionKey } from "@/lib/scheduled-task-ui.js";
import { DotsThree, GitDiff, List, SidebarSimple, Terminal } from "@/lib/icons";
import { visibleAgentCommands } from "@/lib/workspace-tabs.js";
import {
  EMPTY_SESSION_RAIL,
  VISUAL_FEEDBACK_TAB_ID,
  closeProjectTab,
  closeSessionVisualFeedback,
  createEmptyProjectRail,
  createEmptySessionRail,
  hideSessionAgentTab,
  openProjectTool,
  openSessionVisualFeedback,
  openWorkspacePicker,
  readRailWidth,
  resolveWorkspaceActiveId,
  saveRailWidth,
  selectWorkspaceSurface,
  updateKeyedState,
  workspaceProjectKey,
} from "@/lib/workspace-rail-state.js";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TrajectoryPanel } from "@/components/TrajectoryPanel.jsx";
import "../style.css";
import "./apple-design.css";
import "./conversation-design.css";
import "./focus.css";

const SessionContextPanel = lazy(() => import("@/components/SessionContextPanel.jsx").then((module) => ({ default: module.SessionContextPanel })));
const ScheduledTasksPanel = lazy(() => import("@/components/ScheduledTasksPanel.jsx"));
const AgentActivity = lazy(() => import("@/components/AgentActivity.jsx"));

const ConfigDialog = lazy(() =>
  import("@/components/ConfigDialog.jsx").then((module) => ({
    default: module.ConfigDialog,
  })),
);
const ProjectSelector = lazy(() =>
  import("@/components/ProjectSelector.jsx").then((module) => ({
    default: module.ProjectSelector,
  })),
);
const SkillDialog = lazy(() =>
  import("@/components/SkillDialog.jsx").then((module) => ({
    default: module.SkillDialog,
  })),
);
const McpDialog = lazy(() =>
  import("@/components/McpDialog.jsx").then((module) => ({
    default: module.McpDialog,
  })),
);
const HooksDialog = lazy(() =>
  import("@/components/HooksDialog.jsx").then((module) => ({
    default: module.HooksDialog,
  })),
);
const MemoryDialog = lazy(() =>
  import("@/components/MemoryDialog.jsx").then((module) => ({
    default: module.MemoryDialog,
  })),
);
const ScrapbookPanel = lazy(() =>
  import("@/components/ScrapbookPanel.jsx").then((module) => ({
    default: module.ScrapbookPanel,
  })),
);
const ResearchPanel = lazy(() =>
  import("@/components/ResearchPanel.jsx").then((module) => ({
    default: module.ResearchPanel,
  })),
);
const SoulDialog = lazy(() =>
  import("@/components/SoulDialog.jsx").then((module) => ({
    default: module.SoulDialog,
  })),
);
const AboutDialog = lazy(() =>
  import("@/components/AboutDialog.jsx").then((module) => ({
    default: module.AboutDialog,
  })),
);
const WorkspaceRail = lazy(() =>
  import("@/components/WorkspaceRail.jsx").then((module) => ({
    default: memo(module.WorkspaceRail),
  })),
);

const MemoSidebar = memo(Sidebar);
const MemoInputBar = memo(InputBar);
const MemoStatusBar = memo(StatusBar);

function projectLabelFromDir(dir, isGeneral = false) {
  if (isGeneral) return t("generalChat");
  const value = String(dir || "").trim();
  if (!value || value === "unknown") return t("unknownProject");
  return value.split(/[/\\]/).filter(Boolean).pop() || value;
}

function collectSidebarProjectTargets(
  sessions = [],
  currentDir = "",
  runtimeDir = "",
  runtimeIsGeneral = false,
) {
  const targets = new Map();
  const addTarget = (dir, isGeneral = false) => {
    const value = String(dir || "").trim();
    if (!value || value === "unknown" || targets.has(value)) return;
    targets.set(value, {
      dir: value,
      label: projectLabelFromDir(value, isGeneral),
      isGeneral: !!isGeneral,
    });
  };
  for (const session of sessions || []) {
    addTarget(session?.projectDir, session?.isGeneral);
  }
  addTarget(currentDir, false);
  addTarget(runtimeDir, runtimeIsGeneral);
  return Array.from(targets.values());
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

class ErrorBoundary extends Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div
          style={{
            padding: 32,
            color: "#d84f4f",
            fontFamily: "monospace",
            fontSize: 13,
          }}
        >
          <p style={{ fontWeight: 600, marginBottom: 8 }}>{t("renderError")}</p>
          <pre style={{ whiteSpace: "pre-wrap", opacity: 0.8 }}>
            {this.state.error?.message || String(this.state.error)}
          </pre>
          <button
            onClick={() => this.setState({ error: null })}
            style={{
              marginTop: 12,
              padding: "6px 16px",
              borderRadius: 6,
              border: "1px solid #d84f4f",
              background: "transparent",
              color: "#d84f4f",
              cursor: "pointer",
            }}
          >
            {t("retry")}
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

const EMPTY_AGENT_COMMANDS = [];

function subscribeToWindowControls(callback) {
  const overlay = navigator.windowControlsOverlay;
  overlay?.addEventListener("geometrychange", callback);
  return () => overlay?.removeEventListener("geometrychange", callback);
}

function windowControlsVisible() {
  return navigator.windowControlsOverlay?.visible === true;
}

function useAgentCommandList(sessionId, revision) {
  const [snapshot, setSnapshot] = useState(null);
  useEffect(() => {
    if (!sessionId) return undefined;
    const controller = new AbortController();
    fetchAgentTerminals(sessionId, { signal: controller.signal }).then(({ commands }) => {
      if (!controller.signal.aborted) setSnapshot({ sessionId, commands });
    }).catch(() => {});
    return () => controller.abort();
  }, [sessionId, revision]);
  return snapshot?.sessionId === sessionId ? snapshot.commands : EMPTY_AGENT_COMMANDS;
}

function Shell() {
  const [composerDraftStore] = useState(createComposerDraftStore);
  const composerInputRef = useRef(null);
  const { state, actions } = useApp();
  const activity = useActivity(state);
  const desktopTitleBar = useSyncExternalStore(subscribeToWindowControls, windowControlsVisible);
  const approvalRequest = interactiveRequestForSession(state, "approval");
  const userInputRequest = interactiveRequestForSession(state, "userInput");
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [activateProject, setActivateProject] = useState({ dir: "", token: 0 });
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    if (typeof window === "undefined") return false;
    try {
      const raw = localStorage.getItem("codemini-sidebar-collapsed");
      return raw === "1" || raw === "true";
    } catch {
      return false;
    }
  });
  const [railByProject, setRailByProject] = useState({});
  const [sessionRailById, setSessionRailById] = useState({});
  const [chatPageTab, setChatPageTab] = useState("conversation");
  const prevSessionIdRef = useRef(state.currentSessionId);
  if (prevSessionIdRef.current !== state.currentSessionId) {
    prevSessionIdRef.current = state.currentSessionId;
    setChatPageTab("conversation");
  }

  const setSidebarCollapsedAndPersist = useCallback((collapsed) => {
    const value = !!collapsed;
    setSidebarCollapsed(value);
    try {
      localStorage.setItem("codemini-sidebar-collapsed", value ? "1" : "0");
    } catch {
      // Ignore storage failures.
    }
  }, []);
  const rs = state.runtimeState || {};
  const git = useGitWorkspace();
  const currentId = state.currentSessionId || rs.sessionId;
  const workspaceSessionId = state.currentSessionId || "";
  const projectKey = useMemo(
    () =>
      workspaceProjectKey({
        isGeneral: state.isGeneral,
        cwd: rs.cwd || "",
        projectDir: rs.projectDir || "",
      }),
    [state.isGeneral, rs.cwd, rs.projectDir],
  );
  const initialRail = useMemo(() => ({
    ...createEmptyProjectRail(),
    panelWidth: readRailWidth(projectKey),
  }), [projectKey]);
  const projectRail = railByProject[projectKey] || initialRail;
  const sessionRail = sessionRailById[workspaceSessionId] || EMPTY_SESSION_RAIL;
  const sideRailOpen = projectRail.sideRailOpen;
  const updateProjectRail = useCallback((updater) => {
    setRailByProject((current) =>
      updateKeyedState(current, projectKey, updater, () => initialRail),
    );
  }, [projectKey, initialRail]);
  const updateSessionRail = useCallback((updater) => {
    setSessionRailById((current) =>
      updateKeyedState(current, workspaceSessionId, updater, createEmptySessionRail),
    );
  }, [workspaceSessionId]);
  const setSideRailOpen = useCallback((open) => {
    const value = typeof open === "function" ? open(sideRailOpen) : !!open;
    updateProjectRail((rail) => (rail.sideRailOpen === value ? rail : { ...rail, sideRailOpen: value }));
  }, [sideRailOpen, updateProjectRail]);
  const clearWorkspaceOverlay = useCallback(() => {
    updateSessionRail((session) => (session.overlayId ? { ...session, overlayId: null } : session));
  }, [updateSessionRail]);
  const chooseWorkspaceTool = useCallback((type) => {
    if (type === VISUAL_FEEDBACK_TAB_ID) {
      updateSessionRail(openSessionVisualFeedback);
      updateProjectRail((rail) => (rail.sideRailOpen ? rail : { ...rail, sideRailOpen: true }));
      return;
    }
    const id = type === "terminal"
      ? Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("")
      : "";
    updateProjectRail((rail) => openProjectTool(rail, type, id));
    clearWorkspaceOverlay();
  }, [clearWorkspaceOverlay, updateProjectRail, updateSessionRail]);
  const selectWorkspaceTab = useCallback((activeId, agentIds = []) => {
    const next = selectWorkspaceSurface(projectRail, sessionRail, activeId, agentIds);
    updateProjectRail(() => next.projectRail);
    updateSessionRail(() => next.sessionRail);
  }, [projectRail, sessionRail, updateProjectRail, updateSessionRail]);
  const newWorkspaceTab = useCallback(() => {
    updateProjectRail(openWorkspacePicker);
    clearWorkspaceOverlay();
  }, [clearWorkspaceOverlay, updateProjectRail]);
  const closeWorkspaceTab = useCallback(async (tab) => {
    if (tab.type === "agent") {
      updateSessionRail((session) => hideSessionAgentTab(session, tab.id));
      return;
    }
    if (tab.type === VISUAL_FEEDBACK_TAB_ID) {
      updateSessionRail(closeSessionVisualFeedback);
      return;
    }
    if (tab.type === "terminal") await closeTerminalSession(workspaceSessionId, tab.id);
    updateProjectRail((rail) => closeProjectTab(rail, tab.id));
  }, [updateProjectRail, updateSessionRail, workspaceSessionId]);
  const commands = useAgentCommandList(state.currentSessionId, state.agentTerminalRevision);
  const agentCommands = useMemo(
    () => visibleAgentCommands(commands, sessionRail.hiddenAgentTabs),
    [commands, sessionRail.hiddenAgentTabs],
  );
  const agentCommandIds = useMemo(() => agentCommands.map((item) => item.id), [agentCommands]);
  const workspaceActiveId = useMemo(
    () =>
      resolveWorkspaceActiveId({
        projectRail,
        sessionRail,
        agentCommandIds,
      }),
    [agentCommandIds, projectRail, sessionRail],
  );
  const commandStatus = agentCommands.length
    ? t("agentTerminalRunningCount").replace("{{count}}", agentCommands.length)
    : "";
  const workspaceToggleLabel = t(sideRailOpen ? "workspaceCollapseRail" : "workspaceExpandRail");

  const addWorkspaceReference = useCallback((path, type) => {
    composerDraftStore.addFileReference(state.currentSessionId, path, type);
    setChatPageTab("conversation");
    if (window.matchMedia("(width < 48rem)").matches) {
      updateProjectRail((rail) => (rail.sideRailOpen ? { ...rail, sideRailOpen: false } : rail));
    }
    requestAnimationFrame(() => composerInputRef.current?.focus());
  }, [composerDraftStore, state.currentSessionId, updateProjectRail]);

  const reasoningSyncKey = useMemo(
    () =>
      `${rs.reasoningEnabled !== false ? "1" : "0"}:${rs.reasoningAuto === true ? "auto" : "manual"}:${rs.reasoningEffort || "high"}`,
    [rs.reasoningEnabled, rs.reasoningAuto, rs.reasoningEffort],
  );
  const openSettings = useCallback(
    () => actions.setConfigOpen(true),
    [actions],
  );
  const openSkills = useCallback(() => actions.setSkillsOpen(true), [actions]);
  const openMcp = useCallback(() => actions.setMcpOpen(true), [actions]);
  const openHooks = useCallback(() => actions.setHooksOpen(true), [actions]);
  const openMemory = useCallback(() => actions.setMemoryOpen(true), [actions]);
  const openScrapbook = useCallback(() => actions.switchView("scrapbook"), [actions]);
  const openResearch = useCallback(() => actions.openResearchHome(), [actions]);
  const openScheduledTasks = useCallback(() => actions.switchView("scheduled-tasks"), [actions]);
  const openSouls = useCallback(() => actions.setSoulsOpen(true), [actions]);
  const retryMessage = useCallback((messageId) => actions.retryMessage(messageId), [actions]);
  const openAbout = useCallback(() => actions.setAboutOpen(true), [actions]);
  const openProjectSelector = useCallback(
    () => actions.setProjectOpen(true),
    [actions],
  );
  const sidebarProjectTargets = useMemo(
    () =>
      collectSidebarProjectTargets(
        state.sessions,
        "",
        state.runtimeState?.cwd,
        state.isGeneral,
      ),
    [state.sessions, state.runtimeState?.cwd, state.isGeneral],
  );
  const sidebarProjectDirs = useMemo(
    () => sidebarProjectTargets.map((item) => item.dir),
    [sidebarProjectTargets],
  );
  const hasConversation = useMemo(
    () =>
      state.messages.some((message) =>
        ["you", "user", "agent", "assistant"].includes(message?.role),
      ),
    [state.messages],
  );
  const liveTodoDockRef = useRef(null);
  const liveTodoDock = useMemo(
    () =>
      findLiveTodoDock(state.messages, {
        busy: state.busy,
        previous: liveTodoDockRef.current,
        crewActive: Boolean(state.runtimeState?.crewActive),
      }),
    [state.busy, state.messages, state.runtimeState?.crewActive],
  );
  liveTodoDockRef.current = liveTodoDock;
  const dockedGoalMessage = findDockedGoal(state.messages);

  const closeMobileSidebar = useCallback(() => {
    setMobileSidebarOpen(false);
  }, []);
  const openActivity = useCallback(() => {
    closeMobileSidebar();
    actions.switchView("activity");
  }, [actions, closeMobileSidebar]);

  const handleNewSession = useCallback(
    async (...args) => {
      closeMobileSidebar();
      return actions.newSession(...args);
    },
    [actions, closeMobileSidebar],
  );

  const handleSwitchSession = useCallback(
    async (...args) => {
      closeMobileSidebar();
      return actions.switchSession(...args);
    },
    [actions, closeMobileSidebar],
  );

  const handleOpenProject = useCallback(
    async (path, options = {}) => {
      closeMobileSidebar();
      const openingGeneral =
        path === "__codemini_general__" || !String(path || "").trim();
      // Pin the sidebar group only after the server resolves the path, using
      // the resolved cwd so relative/`~` inputs match session project keys.
      // Pinning after success also avoids a stray empty group on failure.
      const result = await actions.openProject(path, options);
      if (!openingGeneral && result?.ok && result.cwd) {
        if (options.activateProject !== false) {
          setActivateProject((prev) => ({
            dir: result.cwd,
            token: prev.token + 1,
          }));
        }
      }
      return result;
    },
    [actions, closeMobileSidebar],
  );

  const handleCollapseSidebar = useCallback(() => {
    setSidebarCollapsedAndPersist(true);
  }, [setSidebarCollapsedAndPersist]);

  const sidebar = (
    <MemoSidebar
        sessions={state.sessions}
        sessionsLoading={state.sessionsLoading}
        sessionPages={state.sessionPages}
        onLoadMoreSessions={actions.loadMoreSessions}
        currentSessionId={currentId}
        onNewSession={handleNewSession}
        onSwitchSession={handleSwitchSession}
        onToggleTheme={actions.toggleTheme}
        onSetTheme={actions.setTheme}
        onOpenSettings={openSettings}
        onOpenSkills={openSkills}
        onOpenMcp={openMcp}
        onOpenHooks={openHooks}
        onOpenMemory={openMemory}
        onOpenScrapbook={openScrapbook}
        onOpenResearch={openResearch}
        onOpenScheduledTasks={openScheduledTasks}
        onOpenActivity={openActivity}
        attentionCount={activity.groups.attention.length}
        unreadActivity={activity.unread.size}
        onOpenSouls={openSouls}
        onOpenAbout={openAbout}
        gitBatch={state.gitBatch}
        versionInfo={state.versionInfo}
        onUpdate={actions.runUpdate}
        updateStatus={state.updateStatus}
        currentView={state.currentView}
        onSwitchView={actions.switchView}
        onOpenProject={handleOpenProject}
        onOpenProjectSelector={openProjectSelector}
        onRefreshSessions={actions.loadSessions}
        onRegenerateSessionTitle={actions.regenerateSessionTitle}
        onRenameSessionTitle={actions.renameSessionTitle}
        onDeleteSession={actions.deleteSession}
        onCollapseSidebar={handleCollapseSidebar}
        hideHeader={desktopTitleBar}
        currentProjectDir={state.runtimeState?.cwd || ""}
        isGeneral={state.isGeneral}
        activateProjectDir={activateProject.dir}
        activateProjectToken={activateProject.token}
      />
  );

  return (
    <div className="codemini-app-shell flex h-screen flex-col overflow-hidden text-(--text-primary)">
      {desktopTitleBar ? (
        <div className="codemini-desktop-titlebar">
          <div className="codemini-desktop-titlebar-inner">
            <img src="/logos/codemini_logo.png" alt="" draggable={false} />
            <span className="truncate">{t("brand")}</span>
            <button
              type="button"
              className="codemini-desktop-sidebar-toggle"
              aria-label={t(sidebarCollapsed ? "expandSidebar" : "collapseSidebar")}
              title={t(sidebarCollapsed ? "expandSidebar" : "collapseSidebar")}
              aria-expanded={!sidebarCollapsed}
              onClick={() => setSidebarCollapsedAndPersist(!sidebarCollapsed)}
            >
              <SidebarSimple size={15} aria-hidden="true" />
            </button>
          </div>
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1">
      {!sidebarCollapsed ? (
        <div className="hidden md:flex h-full shrink-0 py-2 pl-2 pr-0">
          {sidebar}
        </div>
      ) : null}
      <Sheet open={mobileSidebarOpen} onOpenChange={setMobileSidebarOpen}>
        <SheetContent
          side="left"
          className="w-[248px] max-w-[86vw] gap-0 border-r p-0 md:hidden"
          showCloseButton
        >
          <SheetTitle className="sr-only">{t("brand")}</SheetTitle>
          <div className="codemini-app-shell h-full">{sidebar}</div>
        </SheetContent>
      </Sheet>

      <div className="flex-1 flex flex-col min-w-0 min-h-0 p-1.5 sm:p-2">
        {state.currentView === "scheduled-tasks" || state.currentView === "activity" ? (
          <div className="codemini-workspace-panel flex flex-1 flex-col min-h-0 overflow-hidden">
            <div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-(--border-default) px-3 sm:px-5">
              <button
                type="button"
                className="inline-flex size-8 shrink-0 items-center justify-center rounded-md border-0 bg-transparent text-(--text-muted) hover:bg-(--bg-hover) hover:text-(--text-primary) md:hidden"
                aria-label={t("expandSidebar")}
                onClick={() => setMobileSidebarOpen(true)}
              >
                <List size={17} />
              </button>
              {sidebarCollapsed && !desktopTitleBar ? (
                <button
                  type="button"
                  className="hidden size-8 shrink-0 items-center justify-center rounded-md border-0 bg-transparent text-(--text-muted) hover:bg-(--bg-hover) hover:text-(--text-primary) md:inline-flex"
                  aria-label={t("expandSidebar")}
                  title={t("expandSidebar")}
                  onClick={() => setSidebarCollapsedAndPersist(false)}
                >
                  <SidebarSimple size={16} />
                </button>
              ) : null}
              <span className="truncate text-[14px] font-medium text-(--text-primary)">{t(state.currentView === "activity" ? "activityTitle" : "scheduledTasks")}</span>
            </div>
            <Suspense fallback={<div className="p-6 text-[13px] text-(--text-muted)">{t("loading")}</div>}>
              {state.currentView === "activity" ? (
                <AgentActivity activity={activity} onOpen={row => {
                  if (row.unbound) openScheduledTasks();
                  else if (row.id === currentId) actions.switchView("chat");
                  else handleSwitchSession(row.id);
                }} />
              ) : <ScheduledTasksPanel revision={state.scheduledRevision} projectDir={state.isGeneral ? "" : state.runtimeState?.cwd || ""} onOpenSession={handleSwitchSession} />}
            </Suspense>
          </div>
        ) : state.currentView === "sessions" ? (
          <div className="codemini-workspace-panel flex flex-1 flex-col min-h-0 overflow-hidden">
            <SessionPanel
              sessions={state.sessions}
              sessionPages={state.sessionPages}
              onLoadMoreSessions={actions.loadMoreSessions}
              sessionsLoading={state.sessionsLoading}
              currentId={currentId}
              onSwitch={actions.switchSession}
              onNew={() =>
                actions.openProject("__codemini_general__", {
                  view: "chat",
                  newSession: true,
                })
              }
              onDelete={actions.deleteSession}
              onAbort={actions.abortSession}
              onAbortAll={actions.abortAllSessions}
            />
          </div>
        ) : state.currentView === "scrapbook" ? (
          <div className="codemini-workspace-panel flex flex-1 flex-col min-h-0 overflow-hidden">
            <div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-(--border-default) px-3 sm:px-5">
              <button
                type="button"
                className="inline-flex size-8 shrink-0 items-center justify-center rounded-md border-0 bg-transparent text-(--text-muted) hover:bg-(--bg-hover) hover:text-(--text-primary) md:hidden"
                aria-label={t("expandSidebar")}
                onClick={() => setMobileSidebarOpen(true)}
              >
                <List size={17} />
              </button>
              {sidebarCollapsed && !desktopTitleBar ? (
                <button
                  type="button"
                  className="hidden size-8 shrink-0 items-center justify-center rounded-md border-0 bg-transparent text-(--text-muted) hover:bg-(--bg-hover) hover:text-(--text-primary) md:inline-flex"
                  aria-label={t("expandSidebar")}
                  title={t("expandSidebar")}
                  onClick={() => setSidebarCollapsedAndPersist(false)}
                >
                  <SidebarSimple size={16} />
                </button>
              ) : null}
              <span className="truncate text-[14px] font-medium text-(--text-primary)">
                {t("scrapbook")}
              </span>
            </div>
            <Suspense fallback={null}>
              <ScrapbookPanel />
            </Suspense>
          </div>
        ) : state.currentView === "research" ? (
          <div className="codemini-workspace-panel flex flex-1 flex-col min-h-0 overflow-hidden">
            <div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-(--border-default) px-3 sm:px-5">
              <button
                type="button"
                className="inline-flex size-8 shrink-0 items-center justify-center rounded-md border-0 bg-transparent text-(--text-muted) hover:bg-(--bg-hover) hover:text-(--text-primary) md:hidden"
                aria-label={t("expandSidebar")}
                onClick={() => setMobileSidebarOpen(true)}
              >
                <List size={17} />
              </button>
              {sidebarCollapsed && !desktopTitleBar ? (
                <button
                  type="button"
                  className="hidden size-8 shrink-0 items-center justify-center rounded-md border-0 bg-transparent text-(--text-muted) hover:bg-(--bg-hover) hover:text-(--text-primary) md:inline-flex"
                  aria-label={t("expandSidebar")}
                  title={t("expandSidebar")}
                  onClick={() => setSidebarCollapsedAndPersist(false)}
                >
                  <SidebarSimple size={16} />
                </button>
              ) : null}
              <span className="truncate text-[14px] font-medium text-(--text-primary)">
                {t("deepResearch")}
              </span>
            </div>
            <Suspense fallback={null}>
              <ResearchPanel />
            </Suspense>
          </div>
        ) : (
          <div className="relative grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] gap-2 overflow-hidden">
          <div className="codemini-workspace-panel flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {/* Titlebar */}
            <div className="codemini-chat-header shrink-0 border-b border-(--border-default)">
              <div className="codemini-chat-nav">
                <div className="flex items-center gap-2.5 min-w-0">
                  <button
                    type="button"
                    className="md:hidden inline-flex size-8 shrink-0 items-center justify-center rounded-md border-0 bg-transparent text-(--text-muted) hover:bg-(--bg-hover) hover:text-(--text-primary)"
                    aria-label={t("expandSidebar")}
                    onClick={() => setMobileSidebarOpen(true)}
                  >
                    <List size={17} />
                  </button>
                  {sidebarCollapsed && !desktopTitleBar ? (
                    <button
                      type="button"
                      className="hidden md:inline-flex size-8 shrink-0 items-center justify-center rounded-md border-0 bg-transparent text-(--text-muted) hover:bg-(--bg-hover) hover:text-(--text-primary)"
                      aria-label={t("expandSidebar")}
                      title={t("expandSidebar")}
                      onClick={() => setSidebarCollapsedAndPersist(false)}
                    >
                      <SidebarSimple size={16} />
                    </button>
                  ) : null}
                  <span className="font-medium text-[14px] text-(--text-primary) truncate" title={state.isGeneral ? undefined : state.projectCwd}>
                    {state.isGeneral
                      ? t("generalChat")
                      : state.projectCwd || t("currentProject")}
                  </span>
                  {git.isReady && git.isGit && (
                    <button type="button" title={[t("gitDiffTitle"), git.branch].filter(Boolean).join(" · ")}
                      onClick={() => { chooseWorkspaceTool("git"); setSideRailOpen(true); }}
                      className="inline-flex min-w-0 items-center gap-1 text-[12px] text-(--text-muted) hover:text-foreground cursor-pointer">
                      <GitHubIcon size={13} className="shrink-0" />
                      {git.branch ? <span className="truncate">{git.branch}</span> : null}
                      {(git.dirty || Number(git.linesAdded) > 0 || Number(git.linesRemoved) > 0) && (
                        <GitDiff size={13} className="ml-1 shrink-0" />
                      )}
                      {(Number(git.linesAdded) > 0 ||
                        Number(git.linesRemoved) > 0) && (
                        <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[11px]">
                          {Number(git.linesAdded) > 0 && (
                            <span className="text-(--git-added-text)">
                              +{git.linesAdded}
                            </span>
                          )}
                          {Number(git.linesRemoved) > 0 && (
                            <span className="text-(--accent-red)">
                              -{git.linesRemoved}
                            </span>
                          )}
                        </span>
                      )}
                    </button>
                  )}
                </div>
                <Tabs
                  value={chatPageTab}
                  onValueChange={setChatPageTab}
                  className="min-w-0 shrink-0 gap-0"
                >
                  <TabsList variant="line" className="h-8 p-0">
                    <TabsTrigger value="conversation" className="px-2 text-[13px]">
                      {t("chatTabConversation")}
                    </TabsTrigger>
                    <TabsTrigger value="trajectory" className="px-2 text-[13px]">
                      {t("trajectory")}
                    </TabsTrigger>
                    <TabsTrigger value="context" className="px-2 text-[13px]">
                      {t("contextTab")}
                    </TabsTrigger>
                  </TabsList>
                </Tabs>
                <div className="ml-auto flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    className={
                      "relative inline-flex size-8 items-center justify-center rounded-md border-0 cursor-pointer " +
                      (sideRailOpen
                        ? "bg-(--bg-hover) text-(--text-primary)"
                        : "bg-transparent text-(--text-muted) hover:bg-(--bg-hover) hover:text-(--text-primary)")
                    }
                    aria-label={workspaceToggleLabel}
                    title={commandStatus ? `${workspaceToggleLabel} · ${commandStatus}` : workspaceToggleLabel}
                    aria-expanded={sideRailOpen}
                    aria-controls={sideRailOpen ? "chat-workspace-rail" : undefined}
                    onClick={() => setSideRailOpen((open) => !open)}
                  >
                    <SidebarSimple size={16} className="-scale-x-100" />
                    {commandStatus ? (
                      <span aria-hidden="true" className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-(--accent-blue)" />
                    ) : null}
                  </button>
                </div>
              </div>
            </div>

            {/* Plan Progress (during execution) — now rendered as a chat message via plan-overview */}

            <div className="codemini-chat-session flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {/* Chat Panel */}
            {chatPageTab === "context" ? (
              <Suspense fallback={<div className="p-6 text-(--text-muted)" role="status">{t('tokenActivityLoading')}</div>}>
                <SessionContextPanel key={currentId || 'new'} sessionId={currentId} messages={state.messages} busy={state.busy} />
              </Suspense>
            ) : chatPageTab === "trajectory" ? (
              <TrajectoryPanel
                messages={state.messages}
                runtimeState={state.runtimeState}
                sessionId={currentId}
                harnessRevision={state.harnessRevision}
              />
            ) : (
              <ChatPanel
                key={state.currentSessionId || "new-chat"}
                messages={state.messages}
                projectCwd={state.projectCwd}
                skills={state.skills}
                messagesLoading={state.messagesLoading}
                isGeneral={state.isGeneral}
                targetMessageId={state.targetMessageId}
                dockedGoalMessageId={dockedGoalMessage?.id || ""}
                dockedTodoMessageId={liveTodoDock?.messageId || ""}
                busy={state.busy}
                onTargetMessageHandled={actions.clearChatMessageTarget}
                onRetryMessage={retryMessage}
              />
            )}

            {/* Plan Review / Input Area */}
            <div
              hidden={chatPageTab !== "conversation"}
              className="codemini-composer mt-3 mx-auto mb-3 sm:mb-5 shrink-0 z-30 bg-transparent relative"
            >
              <RuntimeActivityStrip
                activities={state.runtimeActivities}
              />
              {state.runtimeState?.scheduledAttention && !state.busy &&
                !state.messages.some(message => ['paused', 'exhausted'].includes(message.goalState?.status)) && (
                <div role="status" className="mb-3 flex flex-wrap items-center gap-3 rounded-xl bg-(--bg-secondary) px-4 py-3 text-[13px]">
                  <div className="min-w-0 flex-1 basis-48">
                    <p className="font-medium text-(--text-primary)">{t('scheduledPausedForYou')}</p>
                    <p className="mt-1 leading-5 text-(--text-secondary)">{t(scheduledAttentionKey(state.runtimeState.scheduledAttention.reason))}</p>
                  </div>
                  <button type="button" className="rounded-lg bg-(--text-primary) px-4 py-2 font-medium text-(--bg-primary) hover:opacity-90" onClick={() => actions.submit({ text: t('scheduledContinueText'), modelText: t('scheduledContinuePrompt') })}>{t('scheduledContinueReview')}</button>
                </div>
              )}
              <CrewProgressDock
                runtimeState={state.runtimeState}
                onCancelWorker={(workerId) => cancelCrewWorker(currentId, workerId)}
              />
              <ReflectApprovalDialog
                open={state.reflectDialogOpen}
                draft={state.pendingReflectApproval}
                error={state.reflectDialogError}
                result={state.reflectDialogResult}
                onOpenChange={actions.setReflectDialogOpen}
                onRetry={() => actions.runChatAction("reflect")}
                onAction={actions.approveReflect}
                onUpdate={actions.updatePendingReflect}
                disabled={state.busy}
              />
              <DreamDialog
                open={state.dreamDialogOpen}
                status={state.dreamDialogStatus}
                result={state.dreamDialogResult}
                error={state.dreamDialogError}
                onOpenChange={actions.setDreamDialogOpen}
                onRetry={() => actions.runChatAction("dream")}
              />
              <ComposerActionDock
                key={`action-dock:${currentId || "new"}`}
                goal={dockedGoalMessage?.goalState} todo={liveTodoDock}
                busy={state.busy}
                onControl={actions.controlGoal}
              />
              {userInputRequest && (
                <div className="mb-[12px]">
                  <UserInputCard
                    key={userInputRequest.id}
                    request={userInputRequest}
                    disabled={!state.runtimeConnected}
                    onRespond={(id, response) => actions.respondToUserInput(id, response, userInputRequest.sessionId)}
                  />
                </div>
              )}
              {approvalRequest && (
                <div className="codemini-composer-approval mb-[12px]">
                  <ApprovalCard
                    key={`${approvalRequest.sessionId}:${approvalRequest.id}`}
                    request={approvalRequest}
                    disabled={!state.runtimeConnected}
                    onDecision={(id, actionName, payload) =>
                      actions.approve(id, actionName, approvalRequest.sessionId, payload)
                    }
                  />
                </div>
              )}
              {rs.status === "interrupted" && !approvalRequest && !userInputRequest && (
                <p role="status" className="mb-2 text-sm text-(--text-secondary)">
                  {t("interactionInterrupted")}
                </p>
              )}
              <MemoInputBar
                key={state.currentSessionId || "no-session"}
                sessionId={state.currentSessionId || ""}
                draftStore={composerDraftStore}
                inputRef={composerInputRef}
                onSubmit={actions.submit}
                onAction={actions.runChatAction}
                onActionStart={actions.prepareChatAction}
                onAbort={actions.abort}
                busy={state.busy}
                disabled={
                  !!state.pendingSpecApproval ||
                  !!state.pendingReflectApproval
                }
                disabledReason={
                  state.pendingReflectApproval
                    ? t("reflectReviewFirst")
                    : state.pendingSpecApproval
                      ? t("specReviewFirst")
                      : ""
                }
                runtimeState={state.runtimeState}
                history={state.history}
                projectCwd={state.projectCwd}
                projectDirs={sidebarProjectDirs}
                hasConversation={hasConversation}
                runningPrompt={state.busy && state.pendingQueues?.[state.currentSessionId]?.length
                  ? state.messages.findLast(message => ["you", "user"].includes(message.role))?.text
                  : ""}
                pendingQueueItems={state.pendingQueues?.[state.currentSessionId]}
                pendingScrapbookContext={state.pendingScrapbookContext}
                soulsRevision={state.soulsRevision}
              />

              {/* Meta row */}
              <div className="flex items-center gap-3 pt-1.5 px-1 sm:px-2 min-h-[24px] overflow-hidden">
                {state.versionInfo?.current && (
                  <span className="hidden sm:inline-flex items-center gap-1 text-[11px] text-(--text-muted) shrink-0">
                    <Terminal size={12} strokeWidth={2.5} className="shrink-0" />
                    Codemini CLI@{state.versionInfo.current}
                  </span>
                )}
                <MemoStatusBar
                  key={`status:${currentId || "new"}`}
                  runtimeState={state.runtimeState}
                  live={state.live}
                  stageLabel={state.stageLabel}
                  compaction={state.busy ? state.runtimeActivities.find(
                    (activity) => activity.key === "compact" && activity.status === "running",
                  ) : undefined}
                />
              </div>
            </div>
            </div>
          </div>
            {sideRailOpen ? (
              <Suspense fallback={null}>
                <WorkspaceRail
                  key={projectKey || "no-project"}
                  locale={getLocale()}
                  tabState={{ ...projectRail, activeId: workspaceActiveId }}
                  onTabChange={(activeId) => selectWorkspaceTab(activeId, agentCommandIds)}
                  onNewTab={newWorkspaceTab}
                  onChooseTool={chooseWorkspaceTool}
                  onCloseTab={closeWorkspaceTab}
                  sessionId={workspaceSessionId}
                  onGitChange={actions.refreshGit}
                  agentBusy={state.busy}
                  projectCwd={
                    state.runtimeState?.cwd || state.projectCwd || ""
                  }
                  isGit={git.isReady ? git.isGit : false}
                  commands={agentCommands}
                  visualFeedbackOpen={sessionRail.visualFeedbackOpen}
                  panelWidth={projectRail.panelWidth}
                  onPanelWidthChange={(panelWidth) => {
                    saveRailWidth(projectKey, panelWidth);
                    updateProjectRail((rail) => (rail.panelWidth === panelWidth ? rail : { ...rail, panelWidth }));
                  }}
                  filesVisited={projectRail.filesVisited}
                  onFilesVisited={(filesVisited) =>
                    updateProjectRail((rail) => (rail.filesVisited === filesVisited ? rail : { ...rail, filesVisited }))
                  }
                  fileTreeState={projectRail.fileTree}
                  onFileTreeStateChange={(fileTree) =>
                    updateProjectRail((rail) => {
                      const current = rail.fileTree || {};
                      if (
                        current.browsePath === fileTree.browsePath &&
                        current.mode === fileTree.mode &&
                        current.searchTerm === fileTree.searchTerm &&
                        current.preview === fileTree.preview
                      ) {
                        return rail;
                      }
                      return { ...rail, fileTree };
                    })
                  }
                  gitSelectedFile={projectRail.gitSelectedFile}
                  onGitSelectedFileChange={(gitSelectedFile) =>
                    updateProjectRail((rail) => (rail.gitSelectedFile === gitSelectedFile ? rail : { ...rail, gitSelectedFile }))
                  }
                  onAddReference={addWorkspaceReference}
                  onClose={() => setSideRailOpen(false)}
                />
              </Suspense>
            ) : null}
          </div>
        )}
      </div>

      </div>

      <SpecApprovalDialog
        spec={state.pendingSpecApproval}
        open={!!state.pendingSpecApproval}
        onAction={actions.approveSpec}
        onUpdate={actions.updatePendingSpec}
        disabled={state.busy}
      />

      <Suspense fallback={null}>
        {state.configOpen && (
          <ConfigDialog
            open={state.configOpen}
            onOpenChange={actions.setConfigOpen}
            status={state.configStatus}
            sessionId={currentId || ""}
            sandboxAvailability={rs.sandboxAvailability}
            sandboxMode={rs.sandboxMode}
            reasoningSyncKey={reasoningSyncKey}
            onSaved={async () => {
              await Promise.all([
                actions.refreshConfigStatus(),
                actions.refreshRuntimeState(),
              ]);
            }}
          />
        )}

        {state.skillsOpen && (
          <SkillDialog
            open={state.skillsOpen}
            onOpenChange={actions.setSkillsOpen}
            projectDirs={sidebarProjectDirs}
            projectTargets={sidebarProjectTargets}
          />
        )}

        {state.mcpOpen && (
          <McpDialog
            open={state.mcpOpen}
            onOpenChange={actions.setMcpOpen}
          />
        )}

        {state.hooksOpen && (
          <HooksDialog
            open={state.hooksOpen}
            onOpenChange={actions.setHooksOpen}
            projectDirs={sidebarProjectDirs}
          />
        )}

        {state.memoryOpen && (
          <MemoryDialog
            open={state.memoryOpen}
            onOpenChange={actions.setMemoryOpen}
            projectDirs={sidebarProjectDirs}
          />
        )}

        {state.soulsOpen && (
          <SoulDialog
            open={state.soulsOpen}
            onOpenChange={actions.setSoulsOpen}
            disabled={state.busy}
          />
        )}

        {state.aboutOpen && (
          <AboutDialog
            open={state.aboutOpen}
            onOpenChange={actions.setAboutOpen}
            version={state.versionInfo?.current}
          />
        )}

        {state.projectOpen && (
          <ProjectSelector
            open={state.projectOpen}
            onOpenChange={actions.setProjectOpen}
            onOpenProject={handleOpenProject}
          />
        )}
      </Suspense>
    </div>
  );
}

function ScrollEdgeObserver() {
  useEffect(() => installScrollEdgeObserver(document), []);
  return null;
}

function App() {
  return (
    <ErrorBoundary>
      <TooltipProvider>
        <AppProvider>
          <ScrollEdgeObserver />
          <Shell />
        </AppProvider>
      </TooltipProvider>
    </ErrorBoundary>
  );
}

createRoot(document.getElementById("root")).render(<App />);

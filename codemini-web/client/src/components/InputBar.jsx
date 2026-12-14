import React, {
  useState,
  useRef,
  useCallback,
  useEffect,
  useMemo,
} from "react";
import { Separator } from "@/components/ui/separator";
import { FileTypeIcon } from "@/components/FileTypeIcon.jsx";
import {
  Archive,
  ArrowSquareOut,
  ArrowUp,
  Camera,
  CaretDown,
  CaretUp,
  Check,
  CircleNotch,
  DotsThree,
  FileText,
  Folder,
  GitLogo,
  Hammer,
  ImageSquare,
  MaskHappy,
  MagnifyingGlass,
  Minus,
  Moon,
  Notebook,
  Paperclip,
  Plus,
  Sparkle,
  TreeStructure,
  X,
} from "@/lib/icons";
import { cn } from "@/lib/utils";
import { getLocale, t } from "../../i18n/index.js";
import { DOCUMENT_ACCEPT } from "../../../shared/document-formats.js";
import * as api from "@/hooks/use-api";
import { useAppActions } from "@/context/app-context.jsx";
import { GoalComposer } from "@/components/GoalComposer.jsx";
import { WindowsSandboxSetup } from "@/components/settings/WindowsSandboxSetup.jsx";
import { useComposerDraft } from "@/hooks/use-composer-draft.js";
import { splitWorkspaceFilePath } from "@/lib/composer-drafts.js";
import { markdownExcerpt } from "@/lib/markdown-excerpt.js";
import { ReasoningQuickControl } from "@/components/ReasoningControls.jsx";
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
} from "@/components/ui/popover";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { USER_ACTION_COMMAND_NAMES } from "@/lib/user-skill-prompt.js";
import {
  executionModeSkillContext,
  filterSkillsForExecutionMode,
  skillIsVisibleInExecutionMode,
} from "@/lib/skill-visibility.js";
import {
  beginActionParameter,
  cancelActionParameter,
  createComposerState,
  findComposerMentionToken,
  formatComposerFileMention,
  parseComposerMentionQuery,
  parseComposerSlashQuery,
  removeComposerMentionToken,
  runComposerAction,
  toggleComposerSkill,
} from "@/lib/chat-composer-state.js";
import {
  getExecutionModeOptions,
  getApprovalModeOptions,
  getSandboxModeOptions,
} from "@/lib/settings-options.js";

const IMPLICIT_SKILLS = new Set();
const INTERNAL_SKILLS = new Set();
const EMPTY_PROJECT_DIRS = Object.freeze([]);

const ACTION_COMMANDS = [
  {
    name: "dream",
    icon: Moon,
    descriptionKey: "composerDreamDescription",
  },
  {
    name: "compact",
    icon: Archive,
    requiresConversation: true,
    descriptionKey: "composerCompactDescription",
  },
  {
    name: "capture",
    icon: Camera,
    descriptionKey: "composerCaptureDescription",
  },
  {
    name: "reflect",
    icon: Sparkle,
    requiresConversation: true,
    descriptionKey: "composerReflectDescription",
  },
];

const INPUT_PILL_CLASS =
  "codemini-input-pill border-0 bg-transparent text-(--text-secondary) h-7 rounded-md inline-flex items-center justify-center gap-1.5 shrink-0 cursor-pointer text-[11px] sm:text-[12px] whitespace-nowrap transition-colors hover:bg-transparent hover:text-(--text-primary) data-[state=open]:bg-transparent data-[state=open]:text-(--text-primary)";

const ATTACHMENT_ACCEPT =
  `image/png,image/jpeg,image/webp,image/gif,.png,.jpg,.jpeg,.webp,.gif,${DOCUMENT_ACCEPT}`;
const IMAGE_MAX_EDGE = 1600;
const SCRAPBOOK_PICKER_PAGE_SIZE = 8;
const IMAGE_JPEG_QUALITY = 0.82;

function isImageFile(file) {
  return String(file?.type || "").startsWith("image/");
}

function compactBytes(bytes = 0) {
  const value = Number(bytes || 0);
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  if (value < 1024) return `${Math.round(value)} B`;
  if (value < 1024 * 1024) return `${Math.round(value / 102.4) / 10} KB`;
  return `${Math.round(value / 1024 / 102.4) / 10} MB`;
}

function getScrapbookAskSummary(entry) {
  const fromJob = String(entry?.latestJob?.resultSummary || "").trim();
  const fromEntry = String(entry?.summary || "").trim();
  return fromJob || fromEntry;
}

function isScrapbookAskBlocked(entry) {
  if (getScrapbookAskSummary(entry)) return false;
  const status = String(entry?.latestJob?.status || "");
  return status === "pending" || status === "running";
}

async function compressImageFile(file) {
  if (!isImageFile(file)) return file;
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(
    1,
    IMAGE_MAX_EDGE / Math.max(bitmap.width, bitmap.height),
  );
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close?.();
  const blob = await new Promise((resolve) =>
    canvas.toBlob(resolve, "image/jpeg", IMAGE_JPEG_QUALITY),
  );
  if (!blob) return file;
  const base = String(file.name || "image").replace(/\.[^.]+$/, "");
  const compressed = new File([blob], `${base || "image"}.jpg`, {
    type: "image/jpeg",
    lastModified: Date.now(),
  });
  return compressed.size < file.size ? compressed : file;
}

function formatCrewDirtyWarning(count = 1) {
  return t("crewDirtyWarning").replace("{count}", String(count || 1));
}

const COMPACT_POPOVER_HEADER_CLASS =
  "px-2 pt-0.5 pb-1 text-[11px] font-medium text-(--text-muted)";
const COMPACT_POPOVER_ITEM_CLASS =
  "flex-none min-h-0 gap-2 rounded-md px-2 py-1.5 data-[state=on]:shadow-none";

function CompactOptionSection({
  title,
  notice,
  children,
  options,
  value,
  onSelect,
  disabled,
  error,
}) {
  return (
    <div className="flex min-w-0 flex-col">
      <div className={COMPACT_POPOVER_HEADER_CLASS}>{title}</div>
      {notice ? (
        <div className="mx-1 mb-1 rounded-md bg-amber-500/10 px-2 py-1 text-[11px] leading-[1.35] text-amber-700 dark:text-amber-400">
          {notice}
        </div>
      ) : null}
      {children}
      <ToggleGroup
        type="single"
        value={value}
        onValueChange={onSelect}
        disabled={disabled}
        size="auto"
        className="flex w-full flex-col items-stretch gap-0.5"
      >
        {options.map((opt) => {
          const Icon = opt.icon;
          const selected = opt.value === value;
          return (
            <ToggleGroupItem
              key={opt.value}
              value={opt.value}
              className={COMPACT_POPOVER_ITEM_CLASS}
            >
              <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                <Icon data-icon="inline-start" size={14} />
              </span>
              <span className="min-w-0 flex-1 overflow-hidden">
                <span className="flex items-center gap-1.5">
                  <span className="min-w-0 flex-1 truncate text-[12px] leading-4">
                    {opt.label}
                  </span>
                  {selected ? (
                    <Check
                      size={13}
                      aria-hidden="true"
                      className="shrink-0 text-(--text-primary)"
                    />
                  ) : null}
                </span>
                {opt.description ? (
                  <span className="mt-px block wrap-break-word text-[11px] font-normal leading-[1.35] text-(--text-muted)">
                    {opt.description}
                  </span>
                ) : null}
              </span>
            </ToggleGroupItem>
          );
        })}
      </ToggleGroup>
      {error ? (
        <div
          role="alert"
          className="px-2 pt-1 text-[11px] leading-snug text-(--accent-red)"
        >
          {error}
        </div>
      ) : null}
    </div>
  );
}

function ModeSelector({
  sessionId,
  current,
  crewActive = false,
  crewDirtyCount = 0,
  disabled = false,
}) {
  const actions = useAppActions();
  const [open, setOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [crewError, setCrewError] = useState("");
  const [crewNotice, setCrewNotice] = useState("");
  const dirtyCount = Math.max(0, Number(crewDirtyCount) || 0);
  const dirtyWarning =
    crewActive && dirtyCount > 0 ? formatCrewDirtyWarning(dirtyCount) : "";
  const MODE_OPTIONS = [
    ...getExecutionModeOptions().filter((option) => option.value !== "crew"),
    {
      value: "crew",
      label: t("crewMode"),
      description: t("crewModeDesc"),
      icon: TreeStructure,
    },
  ];
  const selectedValue = crewActive
    ? "crew"
    : current === "plan" || current === "coding" || current === "code" || current === "spec"
      ? "code"
      : "normal";
  const active =
    MODE_OPTIONS.find((m) => m.value === selectedValue) || MODE_OPTIONS[0];
  const ActiveIcon = active.icon;

  const handleSelect = async (mode) => {
    if (!mode || mode === selectedValue || switching || disabled) return;
    setSwitching(true);
    setCrewError("");
    setCrewNotice("");
    let failed = false;
    let keepOpen = false;
    try {
      if (mode === "crew") {
        const result = await actions.setCrewMode(sessionId, true);
        if (result?.error || result?.ok === false) {
          failed = true;
          const code = String(result?.code || "");
          const message =
            code === "NOT_GIT"
              ? t("crewNeedsGit")
              : code === "NO_COMMIT"
                ? t("crewNeedsCommit")
              : code === "DETACHED"
                ? t("crewNeedsBranch")
                : result?.message || t("crewFailed");
          setCrewError(message);
        } else if (result?.warning) {
          keepOpen = true;
          setCrewNotice(formatCrewDirtyWarning(result?.dirtyCount || 1));
        }
      } else {
        if (crewActive) {
          const off = await actions.setCrewMode(sessionId, false);
          if (off?.error || off?.ok === false) {
            failed = true;
            setCrewError(off?.message || t("crewFailed"));
          }
        }
        if (!failed && mode !== "crew") {
          const result = await api.setExecutionMode(sessionId, mode);
          if (result?.error) {
            failed = true;
            throw new Error(result.message || "Failed to switch mode");
          }
        }
      }
    } catch {
      failed = true;
    } finally {
      setSwitching(false);
    }
    if (!failed && !keepOpen) setOpen(false);
  };

  const refreshCrewDirtyNotice = useCallback(async () => {
    if (!crewActive || !sessionId) {
      setCrewNotice("");
      return;
    }
    try {
      const result = await actions.setCrewMode(sessionId, true);
      if (result?.warning) {
        setCrewNotice(formatCrewDirtyWarning(result?.dirtyCount || 1));
      } else {
        setCrewNotice("");
      }
    } catch {
      setCrewNotice("");
    }
  }, [actions, sessionId, crewActive]);

  useEffect(() => {
    if (dirtyWarning) setCrewNotice(dirtyWarning);
    else if (!open) setCrewNotice("");
  }, [dirtyWarning, open]);

  const handleOpenChange = (next) => {
    if (disabled) return;
    setOpen(next);
    if (next) void refreshCrewDirtyNotice();
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            INPUT_PILL_CLASS,
            "px-2.5",
            dirtyWarning && "text-amber-700 dark:text-amber-400",
            disabled && "opacity-50 pointer-events-none",
          )}
          disabled={disabled}
          title={
            dirtyWarning ||
            (disabled ? t("switchModeDisabled") : t("switchMode"))
          }
        >
          <ActiveIcon size={14} />
          <span className="truncate">{active.label}</span>
          {dirtyWarning ? <GitLogo size={12} className="shrink-0" /> : null}
          <CaretDown size={11} />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={6}
        className="w-68 max-w-[calc(100vw-32px)] p-1.5"
      >
        <CompactOptionSection
          title={t("executionMode")}
          options={MODE_OPTIONS}
          value={selectedValue}
          onSelect={handleSelect}
          disabled={disabled || switching}
        />
        {crewError ? (
          <div className="flex items-center gap-1.5 px-2 pt-1 text-[11px] leading-snug text-destructive">
            <GitLogo size={13} className="shrink-0" />
            <span>{crewError}</span>
          </div>
        ) : null}
        {crewNotice || dirtyWarning ? (
          <div className="flex items-center gap-1.5 px-2 pt-1 text-[11px] leading-snug text-amber-600 dark:text-amber-400">
            <GitLogo size={13} className="shrink-0" />
            <span>{crewNotice || dirtyWarning}</span>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

function AccessShuttle({
  sessionId,
  sandboxMode,
  sandboxAvailability = null,
  showSandbox = false,
  onSandboxChange,
  approvalMode,
  showApproval = false,
  disabled = false,
}) {
  const [open, setOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState("");
  const sandboxOptions = getSandboxModeOptions({ sandboxMode, availability: sandboxAvailability });
  const approvalOptions = getApprovalModeOptions();
  const selectedSandbox =
    sandboxOptions.find((item) => item.value === sandboxMode)
    || getSandboxModeOptions().find((item) => item.value === sandboxMode)
    || sandboxOptions[0];
  const selectedApproval =
    approvalOptions.find((item) => item.value === approvalMode) || approvalOptions[0];
  const unavailable = sandboxAvailability?.confineAvailable === false && sandboxMode !== "danger-full-access";
  const sandboxLabel = unavailable ? t("sandboxUnavailableMode") : selectedSandbox?.label || "";
  const sandboxNotice = unavailable ? t("sandboxModeUnavailableDesc") : "";
  const SandboxIcon = selectedSandbox?.icon;
  const ApprovalIcon = selectedApproval?.icon;
  const both = showSandbox && showApproval;

  const handleSandbox = async (mode) => {
    if (!mode || mode === sandboxMode || switching || disabled) return;
    if (!sandboxOptions.some((item) => item.value === mode)) return;
    setSwitching(true);
    setError("");
    try {
      await onSandboxChange(sessionId, mode);
    } catch (err) {
      setError(err?.message || t("actionFailed"));
    } finally {
      setSwitching(false);
    }
  };

  const handleApproval = async (mode) => {
    if (!mode || mode === approvalMode || switching || disabled) return;
    setSwitching(true);
    try {
      const result = await api.setApprovalMode(sessionId, mode);
      if (result?.error) throw new Error(result.message || "Failed to switch approval mode");
    } catch {
    } finally {
      setSwitching(false);
    }
  };

  const title = disabled
    ? t("switchModeDisabled")
    : unavailable
      ? sandboxNotice
      : both
        ? t("switchAccessShuttle")
        : showSandbox
          ? t("switchSandboxMode")
          : t("switchApprovalMode");

  return (
    <Popover open={open} onOpenChange={(next) => !disabled && !switching && setOpen(next)}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            INPUT_PILL_CLASS,
            "px-2.5",
            (switching || disabled) && "opacity-50 pointer-events-none",
          )}
          disabled={disabled || switching}
          aria-busy={switching}
          title={title}
        >
          {switching ? (
            <CircleNotch size={14} className="animate-spin" />
          ) : showSandbox && SandboxIcon ? (
            <SandboxIcon size={14} />
          ) : ApprovalIcon ? (
            <ApprovalIcon size={14} />
          ) : null}
          {showSandbox ? (
            <span className={cn("max-w-28 truncate", unavailable && "text-amber-700 dark:text-amber-400")}>{sandboxLabel}</span>
          ) : null}
          {both ? <span aria-hidden="true" className="text-(--text-muted)">·</span> : null}
          {showApproval && selectedApproval ? (
            <>
              {both && ApprovalIcon ? <ApprovalIcon size={14} /> : null}
              <span className="max-w-24 truncate">{selectedApproval.label}</span>
            </>
          ) : null}
          <CaretDown size={11} />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={6}
        className="w-[19.5rem] max-w-[calc(100vw-32px)] max-h-[calc(100vh-8rem)] overflow-y-auto p-1.5"
      >
        <div className="flex flex-col">
          {showSandbox ? (
            <CompactOptionSection
              title={t("sandboxMode")}
              notice={sandboxNotice}
              options={sandboxOptions}
              value={sandboxMode}
              onSelect={handleSandbox}
              disabled={disabled || switching}
              error={error}
            >
              <WindowsSandboxSetup availability={sandboxAvailability} disabled={disabled || switching} compact />
            </CompactOptionSection>
          ) : null}
          {both ? <Separator className="my-1.5 bg-(--border-default)" /> : null}
          {showApproval ? (
            <CompactOptionSection
              title={t("approvalMode")}
              notice={t("approvalModeHelp")}
              options={approvalOptions}
              value={approvalMode}
              onSelect={handleApproval}
              disabled={disabled || switching}
            />
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function SoulQuickSwitch({ disabled = false, mode = "normal", soulsRevision }) {
  const actions = useAppActions();
  const [souls, setSouls] = useState([]);
  const [active, setActive] = useState("");
  const [open, setOpen] = useState(false);
  const [activationError, setActivationError] = useState("");
  const category = executionModeSkillContext(mode);

  const loadSouls = useCallback(async () => {
    try {
      const list = await api.fetchSouls();
      const arr = (Array.isArray(list) ? list : []).filter(
        (soul) => (soul.category || "coding") === category,
      );
      setSouls(arr);
      const current = arr.find((s) => s.active);
      setActive(current ? current.name : "");
    } catch {}
  }, [category]);

  useEffect(() => {
    loadSouls();
  }, [loadSouls]);

  useEffect(() => {
    if (soulsRevision > 0) {
      loadSouls();
    }
  }, [soulsRevision, loadSouls]);

  const handleActivate = async (soul) => {
    if (disabled || !soul?.name) return;
    setActivationError("");
    try {
      await api.activateSoul(soul.name, soul.category || category);
      setActive(soul.name);
      setOpen(false);
      await loadSouls();
      actions.notifySoulsChanged();
    } catch (error) {
      setActivationError(error?.message || t("actionFailed"));
    }
  };

  return (
    <Popover open={open} onOpenChange={(next) => !disabled && setOpen(next)}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            INPUT_PILL_CLASS,
            "px-2.5",
            disabled && "opacity-50 pointer-events-none",
          )}
          disabled={disabled}
          title={disabled ? t("inputDisabled") : t("soulSwitch")}
        >
          <MaskHappy size={14} />
          <span className="truncate max-w-[60px]">{active || "default"}</span>
          <CaretDown size={11} />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={6}
        className="w-52 rounded-md p-1"
      >
        <div className="text-[11px] text-(--text-muted) px-2 py-1.5 font-medium">
          {t("switchSoul")} ·{" "}
          {category === "daily"
            ? t("skillContextDaily")
            : t("skillContextCoding")}
        </div>
        {activationError && (
          <p role="alert" className="px-2 py-1.5 text-[12px] text-(--accent-red)">
            {activationError}
          </p>
        )}
        <div className="flex flex-col gap-0.5">
          {souls.map((soul) => (
            <button
              key={`${soul.category}-${soul.scope}-${soul.name}`}
              disabled={disabled}
              className={cn(
                "w-full border-0 rounded-md px-2 py-1.5 text-left text-[12px] cursor-pointer flex items-center gap-2",
                disabled && "opacity-50 cursor-not-allowed",
                soul.active
                  ? "bg-(--bg-active) text-(--text-primary) font-medium"
                  : "bg-transparent text-(--text-secondary) hover:bg-(--bg-hover) hover:text-(--text-primary)",
              )}
              onClick={() => handleActivate(soul)}
            >
              <span className="truncate flex-1">{soul.name}</span>
              <span className="text-[10px] text-(--text-muted) shrink-0">
                {soul.scope === "builtin" ? t("builtin") : t("custom")}
              </span>
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function WorkspaceReferenceIcon({ item }) {
  return item.type === "directory"
    ? <Folder size={15} weight="fill" className="shrink-0 text-(--text-muted)" aria-hidden="true" />
    : <FileTypeIcon path={item.path} size="sm" />;
}

function ActionSkillPalette({
  query,
  error,
  onQueryChange,
  onSelect,
  visible,
  projectDirs = EMPTY_PROJECT_DIRS,
  defaultSkillNames = [],
  mode = "normal",
  hasConversation = false,
  sessionId = "",
  slashMode = false,
  mentionMode = false,
  onClose,
}) {
  const [catalog, setCatalog] = useState([]);
  const [workspaceFiles, setWorkspaceFiles] = useState([]);
  const [workspaceFilesLoading, setWorkspaceFilesLoading] = useState(false);
  const [workspaceFilesError, setWorkspaceFilesError] = useState("");
  const [workspaceFilesTruncated, setWorkspaceFilesTruncated] = useState(false);
  const [hoveredItem, setHoveredItem] = useState(null);
  const searchRef = useRef(null);
  const containerRef = useRef(null);
  const workspaceSearchRequestRef = useRef(0);

  useEffect(() => {
    if (!visible) return;
    const handlePointerDown = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        onClose?.();
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [visible, onClose]);

  useEffect(() => {
    let cancelled = false;
    if (visible && !mentionMode) {
      api
        .fetchCommands(sessionId)
        .then((list) => {
          if (cancelled) return;
          setCatalog((Array.isArray(list) ? list : []).map((item) => (
            typeof item === "string" ? { name: item, kind: "command" } : item
          )));
        })
        .catch(() => {
          api.fetchSkills().then((list) => {
            if (cancelled) return;
            setCatalog(
              (Array.isArray(list) ? list : []).map((skill) => ({ ...skill, kind: "skill" })),
            );
          }).catch(() => {});
        });
    }
    return () => {
      cancelled = true;
    };
  }, [visible, mentionMode, projectDirs, mode, sessionId]);

  useEffect(() => {
    if (!visible || !mentionMode) return undefined;
    const requestId = workspaceSearchRequestRef.current + 1;
    workspaceSearchRequestRef.current = requestId;
    setWorkspaceFilesLoading(true);
    setWorkspaceFilesError("");
    setWorkspaceFiles([]);
    setWorkspaceFilesTruncated(false);
    const timer = setTimeout(() => {
      api
        .searchWorkspaceFiles(sessionId, query)
        .then((result) => {
          if (workspaceSearchRequestRef.current !== requestId) return;
          setWorkspaceFiles(
            Array.isArray(result?.files) ? result.files : [],
          );
          setWorkspaceFilesTruncated(result?.truncated === true);
        })
        .catch((requestError) => {
          if (workspaceSearchRequestRef.current !== requestId) return;
          setWorkspaceFiles([]);
          setWorkspaceFilesTruncated(false);
          setWorkspaceFilesError(
            String(requestError?.message || t("workspaceFileSearchFailed")),
          );
        })
        .finally(() => {
          if (workspaceSearchRequestRef.current === requestId) {
            setWorkspaceFilesLoading(false);
          }
        });
    }, 100);
    return () => {
      clearTimeout(timer);
    };
  }, [visible, mentionMode, query, sessionId]);

  useEffect(() => {
    if (visible && !slashMode && !mentionMode) searchRef.current?.focus();
  }, [visible, slashMode, mentionMode]);

  const locale = getLocale();
  const needle = query.trim().toLowerCase();
  const actionItems = useMemo(
    () =>
      ACTION_COMMANDS.map((command) => ({
        ...command,
        description: t(command.descriptionKey),
      })).filter(
        (command) =>
          !needle ||
          command.name.includes(needle) ||
          command.description.toLowerCase().includes(needle),
      ).map((command) => ({
        ...command,
        disabled: command.requiresConversation && !hasConversation,
        kind: "action",
        key: `action-${command.name}`,
      })),
    [needle, hasConversation, locale],
  );

  const skillItems = useMemo(
    () =>
      filterSkillsForExecutionMode(
        catalog.filter((item) => item.kind === "skill"),
        mode,
      )
        .filter(
          (skill) =>
            !defaultSkillNames.includes(skill.name) &&
            (!needle ||
              skill.name.toLowerCase().includes(needle) ||
              (skill.description || "").toLowerCase().includes(needle)),
        )
        .map((skill) => ({
          name: skill.name,
          icon: Hammer,
          description: skill.description || t("composerManualSkill"),
          contexts: skill.contexts,
          kind: "skill",
          key: `skill-${skill.name}`,
        })),
    [catalog, mode, needle, defaultSkillNames, locale],
  );

  const commandItems = useMemo(
    () => catalog
      .filter((item) => item.kind === "command")
      .filter((item, index, items) => items.findIndex((candidate) => candidate.name === item.name) === index)
      .filter((item) => !needle
        || item.name.toLowerCase().includes(needle)
        || (item.description || "").toLowerCase().includes(needle))
      .map((item) => ({
        ...item,
        icon: TreeStructure,
        description: item.description || t("composerProjectCommand"),
        kind: "command",
        key: `command-${item.name}`,
      })),
    [catalog, needle, locale],
  );

  const fileItems = useMemo(
    () =>
      workspaceFiles.map((file) => {
        const { dir, name } = splitWorkspaceFilePath(file.path);
        return {
          name: name || file.name || file.path,
          path: file.path,
          type: file.type,
          dir,
          description: "",
          kind: "file",
          key: `file-${file.path}`,
        };
      }),
    [workspaceFiles],
  );

  const allItems = useMemo(
    () =>
      mentionMode
        ? fileItems
        : [...actionItems, ...commandItems, ...skillItems],
    [mentionMode, fileItems, actionItems, commandItems, skillItems],
  );

  useEffect(() => {
    if (!visible) return;
    setHoveredItem(allItems[0]?.key || null);
  }, [visible, query, allItems]);

  useEffect(() => {
    if (!visible || allItems.length === 0) return undefined;
    const handleKeyDown = (event) => {
      if (!["ArrowDown", "ArrowUp", "Enter", "Escape"].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        onClose?.();
        return;
      }
      const currentIndex = Math.max(0, allItems.findIndex((item) => item.key === hoveredItem));
      if (event.key === "Enter") {
        const item = allItems[currentIndex] || allItems[0];
        if (!item.disabled) onSelect(item);
        return;
      }
      const direction = event.key === "ArrowDown" ? 1 : -1;
      const next = (currentIndex + direction + allItems.length) % allItems.length;
      setHoveredItem(allItems[next].key);
    };
    document.addEventListener("keydown", handleKeyDown, true);
    return () => document.removeEventListener("keydown", handleKeyDown, true);
  }, [visible, allItems, hoveredItem, onClose, onSelect]);

  if (!visible) return null;
  const hasItems = allItems.length > 0;

  const renderSection = (title, items) => {
    if (!items.length) return null;
    return (
      <div className="py-1">
        <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.45px] text-(--text-muted)">
          {title}
        </div>
        <div className="flex flex-col gap-0.5">
          {items.map((item) => {
            const Icon = item.icon;
            const isHovered = hoveredItem === item.key;
            const isFile = item.kind === "file";
            return (
              <button
                key={item.key}
                type="button"
                role="option"
                aria-selected={isHovered}
                disabled={item.disabled}
                title={
                  item.disabled ? t("actionRequiresConversation") : undefined
                }
                className={cn(
                  "action-skill-palette-item w-full border-0 rounded-md px-2.5 py-2 text-left cursor-pointer grid items-center gap-2 text-[12px] transition-colors outline-none shadow-none focus:outline-none focus:shadow-none focus-visible:outline-none focus-visible:shadow-none",
                  isFile
                    ? "grid-cols-[22px_minmax(0,1fr)_auto]"
                    : item.kind === "action"
                      ? "grid-cols-[22px_minmax(80px,32%)_minmax(0,1fr)] items-start"
                      : "grid-cols-[22px_minmax(96px,180px)_minmax(0,1fr)_auto] items-start",
                  item.disabled
                    ? "cursor-not-allowed bg-transparent text-(--text-muted) opacity-45"
                    : isHovered
                      ? "bg-(--bg-hover) text-(--text-primary)"
                      : "bg-transparent text-(--text-secondary) hover:bg-(--bg-hover) hover:text-(--text-primary)",
                )}
                onClick={() => onSelect(item)}
                onMouseEnter={() => setHoveredItem(item.key)}
                onMouseLeave={() => setHoveredItem(null)}
              >
                {isFile ? (
                  <span className="inline-flex size-5 items-center justify-center">
                    <WorkspaceReferenceIcon item={item} />
                  </span>
                ) : (
                  <span
                    className={cn(
                      "mt-0.5 inline-flex size-5 items-center justify-center rounded-md transition-colors",
                      item.kind === "action"
                        ? "bg-(--accent-cyan-bg) text-(--accent-cyan)"
                        : "bg-(--accent-purple-bg) text-(--accent-purple)",
                      !isHovered && "opacity-80",
                    )}
                  >
                    <Icon size={12} />
                  </span>
                )}
                {isFile ? (
                  <span
                    className="flex min-w-0 items-center gap-1.5 font-mono leading-5"
                    title={`@${item.path}`}
                  >
                    <span className="shrink-0 text-(--text-primary)">{item.name}</span>
                    {item.dir ? (
                      <span className="min-w-0 truncate text-[11px] text-(--text-muted)">
                        ({item.dir})
                      </span>
                    ) : null}
                  </span>
                ) : (
                  <span className="truncate font-medium leading-5 font-mono">
                    /{item.name}
                  </span>
                )}
                {!isFile ? (
                  <span
                    className="text-(--text-muted) text-[11px] leading-5 overflow-hidden"
                    style={{
                      display: "-webkit-box",
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: "vertical",
                    }}
                  >
                    {item.description}
                  </span>
                ) : null}
                {isFile ? (
                  <kbd
                    className={cn(
                      "rounded border border-(--border-default) bg-(--bg-secondary) px-1.5 py-0.5 font-sans text-[9px] leading-none text-(--text-muted) transition-opacity",
                      !isHovered && "opacity-0",
                    )}
                  >
                    Enter
                  </kbd>
                ) : item.kind !== "action" ? (
                  <span className="mt-0.5 rounded-full border border-(--accent-purple)/25 px-1.5 py-0.5 text-[10px] uppercase leading-none text-(--accent-purple)">
                    {t(`composerKind_${item.kind}`)}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div
      ref={containerRef}
      role="listbox"
      aria-label={mentionMode ? t("workspaceFiles") : t("searchActionsAndSkills")}
      aria-busy={mentionMode && workspaceFilesLoading}
      className="absolute bottom-full left-0 right-0 z-50 mb-1.5 overflow-hidden rounded-lg border border-(--border-default) bg-(--bg-primary) shadow-[var(--shadow-default)] motion-safe:animate-in motion-safe:zoom-in-95 motion-safe:slide-in-from-bottom-2"
    >
      <div className="max-h-[360px] overflow-y-auto [scrollbar-width:thin]">
        {!slashMode && !mentionMode ? <div className="sticky top-0 z-10 border-b border-(--border-default) bg-(--bg-primary) px-2 pt-2 pb-1.5">
          <label className="action-skill-palette-search-shell flex items-center gap-2 rounded-md px-2">
            <MagnifyingGlass size={14} className="text-(--text-muted)" />
            <input
              ref={searchRef}
              type="search"
              value={query}
              onChange={(event) => onQueryChange(event.target.value)}
              aria-label={t("searchActionsAndSkills")}
              placeholder={t("searchActionsAndSkills")}
              className="action-skill-palette-search h-8 min-w-0 flex-1 appearance-none border-0 bg-transparent p-0 text-[12px] text-(--text-primary) shadow-none outline-none ring-0 cursor-text placeholder:text-(--text-muted) focus:outline-none focus:ring-0 focus:shadow-none focus-visible:outline-none focus-visible:ring-0 focus-visible:shadow-none"
            />
          </label>
          {error ? (
            <div
              role="alert"
              className="px-1 pt-1.5 text-[11px] text-(--accent-red)"
            >
              {error}
            </div>
          ) : null}
        </div> : null}
        {/* <div className="px-2.5 py-1.5 text-[11px] text-(--text-muted) font-medium flex items-center gap-1.5 uppercase tracking-[0.45px]">
          Commands
        </div>
        <Separator className="my-2 bg-(--border-default)" /> */}
        {mentionMode && workspaceFilesLoading && !hasItems ? (
          <div className="flex items-center justify-center gap-2 px-2.5 py-5 text-[12px] text-(--text-muted)">
            <CircleNotch size={14} className="animate-spin" />
            <span>{t("workspaceFileSearching")}</span>
          </div>
        ) : null}
        {mentionMode && workspaceFilesError ? (
          <div role="alert" className="px-2.5 py-4 text-center text-[12px] text-(--accent-red)">
            {workspaceFilesError}
          </div>
        ) : null}
        {!hasItems && !workspaceFilesLoading && !workspaceFilesError && (
          <div className="px-2.5 py-5 text-[12px] text-(--text-muted) text-center">
            {mentionMode ? t("noMatchingFiles") : t("noMatchingCommands")}
          </div>
        )}
        {renderSection(
          mentionMode ? t("workspaceFiles") : t("composerActions"),
          mentionMode ? fileItems : actionItems,
        )}
        {!mentionMode &&
          actionItems.length > 0 && (commandItems.length > 0 || skillItems.length > 0) && (
          <Separator className=" my-1 bg-(--border-default)" />
        )}
        {!mentionMode && renderSection(t("composerCommands"), commandItems)}
        {!mentionMode && commandItems.length > 0 && skillItems.length > 0 && (
          <Separator className=" my-1 bg-(--border-default)" />
        )}
        {!mentionMode && renderSection(t("composerSkills"), skillItems)}
        {mentionMode && hasItems ? (
          <div className="sticky bottom-0 flex items-center justify-between gap-3 border-t border-(--border-default) bg-(--bg-primary)/95 px-2.5 py-1.5 text-[10px] text-(--text-muted) backdrop-blur-sm">
            <span>{t("workspaceFilePickerHint")}</span>
            {workspaceFilesTruncated ? <span>{t("workspaceFileResultsLimited")}</span> : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function InputBar({
  sessionId,
  draftStore,
  inputRef,
  onSubmit,
  onAction,
  onActionStart,
  onAbort,
  busy,
  disabled = false,
  disabledReason = "",
  runtimeState,
  history: externalHistory,
  projectCwd,
  projectDirs = EMPTY_PROJECT_DIRS,
  hasConversation = false,
  pendingQueueItems = [],
  pendingScrapbookContext,
  soulsRevision,
}) {
  const actions = useAppActions();
  const {
    draft,
    setValue, setAttachments, setReferencedFiles, setSelectedSkills, setScrapbookContext,
    setDismissedDefaultSkills, setActionParameter, setAttachmentError,
  } = useComposerDraft(draftStore, sessionId);
  const {
    value, attachments, referencedFiles, selectedSkills, scrapbookContext,
    dismissedDefaultSkills, actionParameter, attachmentError, uploadingAttachments,
  } = draft;
  const [history, setHistory] = useState([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [draftBeforeHistory, setDraftBeforeHistory] = useState("");
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState("");
  const [paletteSlashMode, setPaletteSlashMode] = useState(false);
  const [paletteMentionMode, setPaletteMentionMode] = useState(false);
  const [paletteError, setPaletteError] = useState("");
  const [actionSubmitting, setActionSubmitting] = useState(false);
  const [scrapbookPickerOpen, setScrapbookPickerOpen] = useState(false);
  const [scrapbookEntries, setScrapbookEntries] = useState([]);
  const [scrapbookLoading, setScrapbookLoading] = useState(false);
  const [scrapbookQuery, setScrapbookQuery] = useState("");
  const [scrapbookVisibleCount, setScrapbookVisibleCount] = useState(
    SCRAPBOOK_PICKER_PAGE_SIZE,
  );
  const ownInputRef = useRef(null);
  const textareaRef = inputRef || ownInputRef;
  const fileInputRef = useRef(null);
  const actionSubmissionRef = useRef(false);
  const imeComposingRef = useRef(false);
  const mentionCursorRef = useRef(0);

  const rs = runtimeState || {};
  const mode = rs.mode || "normal";
  const approvalMode = rs.approvalMode || "auto";
  const approvalUiEnabled = rs.approvalUiEnabled !== false;
  const sandboxMode = rs.sandboxMode || "workspace-write";
  const sandboxUiEnabled = rs.sandboxUiEnabled === true;
  const reasoningEnabled = rs.reasoningEnabled !== false;
  const reasoningAuto = rs.reasoningAuto === true;
  const reasoningEffort = rs.reasoningEffort || "high";
  const defaultSkillNames = useMemo(
    () =>
      (Array.isArray(rs.alwaysSkillNames) ? rs.alwaysSkillNames : [])
        .map((name) => String(name || "").trim())
        .filter(Boolean),
    [rs.alwaysSkillNames],
  );
  const visibleDefaultSkillNames = useMemo(
    () => defaultSkillNames.filter((name) => !dismissedDefaultSkills.has(name)),
    [defaultSkillNames, dismissedDefaultSkills],
  );
  const filteredScrapbookEntries = useMemo(() => {
    const query = scrapbookQuery.trim().toLowerCase();
    if (!query) return scrapbookEntries;
    return scrapbookEntries.filter((entry) => {
      const haystack = [
        entry?.title,
        entry?.summary,
        entry?.contentText,
        entry?.sourceUrl,
      ]
        .map((item) => String(item || "").toLowerCase())
        .join("\n");
      return haystack.includes(query);
    });
  }, [scrapbookEntries, scrapbookQuery]);
  const visibleScrapbookEntries = useMemo(
    () => filteredScrapbookEntries.slice(0, scrapbookVisibleCount).map((entry) => ({
      entry,
      preview:
        markdownExcerpt(entry.summary) ||
        markdownExcerpt(entry.contentText) ||
        entry.sourceUrl,
    })),
    [filteredScrapbookEntries, scrapbookVisibleCount],
  );
  const hasMoreScrapbookEntries =
    filteredScrapbookEntries.length > visibleScrapbookEntries.length;
  const removeDefaultSkill = useCallback((name) => {
    setDismissedDefaultSkills((prev) => new Set([...prev, name]));
  }, []);
  const selectedSkillNames = useMemo(
    () => selectedSkills.map((skill) => skill.name).filter(Boolean),
    [selectedSkills],
  );
  const inputLocked = !sessionId || busy || disabled || uploadingAttachments;
  // While a turn is running the composer stays unlocked so new prompts can be
  // queued; only hard blockers lock it.
  const composerLocked = !sessionId || disabled || uploadingAttachments;
  const isGeneralChat = projectCwd === "__codemini_general__";
  const hasComposerContent = Boolean(
    value.trim() ||
      attachments.length > 0 ||
      referencedFiles.length > 0 ||
      scrapbookContext ||
      selectedSkills.length > 0,
  );

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = `${Math.min(textarea.scrollHeight, 160)}px`;
  }, [value]);

  useEffect(() => {
    setSelectedSkills((current) => {
      const visible = current.filter((skill) => skillIsVisibleInExecutionMode(skill, mode));
      return visible.length === current.length ? current : visible;
    });
  }, [mode, setSelectedSkills]);

  useEffect(() => {
    if (externalHistory && externalHistory.length && history.length === 0) {
      setHistory([...externalHistory].reverse());
    }
  }, [externalHistory]);

  useEffect(() => {
    if (!pendingScrapbookContext?.attachment) return;
    setScrapbookContext({
      entryId: pendingScrapbookContext.entryId,
      attachment: pendingScrapbookContext.attachment,
      modelText: pendingScrapbookContext.modelText || "",
    });
    actions.clearPendingScrapbookContext?.();
  }, [actions, pendingScrapbookContext, setScrapbookContext]);

  useEffect(() => {
    if (!inputLocked || actionSubmitting) return;
    setPaletteOpen(false);
  }, [inputLocked, actionSubmitting]);

  const submitCurrent = useCallback(
    async (priority = false, goalState = null, onAccepted) => {
      const val = goalState?.objective || value.trim();
      const hasText = val.length > 0;
      const hasAttachments = attachments.length > 0;
      const hasFileReferences = referencedFiles.length > 0;
      const hasScrapbookContext = Boolean(scrapbookContext);
      const hasSkills = selectedSkills.length > 0;
      if (
        (!hasText &&
          !hasAttachments &&
          !hasFileReferences &&
          !hasScrapbookContext &&
          !hasSkills) ||
        composerLocked
      ) {
        if (goalState) throw new Error(t("goalSessionBusy"));
        return;
      }

      let fallbackText = val;
      if (
        !hasText &&
        (hasAttachments || hasScrapbookContext || hasFileReferences)
      ) {
        fallbackText = hasFileReferences
          ? t("fileReferenceFallbackPrompt")
          : t("attachmentFallbackPrompt");
      }

      const fileReferenceText = referencedFiles
        .map((item) => formatComposerFileMention(item.path))
        .join("\n");
      const modelContext = [scrapbookContext?.modelText, fileReferenceText]
        .filter(Boolean)
        .join("\n\n");

      const dismissedSkills = [...dismissedDefaultSkills];
      try {
        const result = await onSubmit(
          {
            text: fallbackText,
            ...(goalState ? { goalState } : {}),
            skillNames: selectedSkillNames,
            fileReferences: referencedFiles.map(({ path, name, dir }) => ({
              path,
              name,
              dir,
            })),
            attachmentIds: attachments.map((item) => item.id).filter(Boolean),
            attachments: scrapbookContext
              ? [...attachments, scrapbookContext.attachment]
              : attachments,
            dismissedAlwaysSkills: dismissedSkills,
            ...(modelContext
              ? { modelText: modelContext }
              : {}),
          },
          {
            priority, sessionId,
            ...(onAccepted ? { onAccepted: () => {
              draftStore.clearSubmitted(sessionId, draft);
              onAccepted();
            } } : {}),
          },
        );
        if (result?.sessionBusy || result?.type === "busy" || result?.error) {
          if (goalState) throw new Error(result.message || t("goalSessionBusy"));
          return;
        }
      } catch (error) {
        if (goalState) throw error;
        return;
      }
      if (!onAccepted) draftStore.clearSubmitted(sessionId, draft);
      setPaletteOpen(false);
      setPaletteSlashMode(false);
      setPaletteMentionMode(false);
      setHistoryIndex(-1);
    },
    [
      value,
      attachments,
      referencedFiles,
      scrapbookContext,
      selectedSkills,
      selectedSkillNames,
      dismissedDefaultSkills,
      composerLocked,
      onSubmit,
      draftStore,
      sessionId,
      draft,
    ],
  );

  const handleKeyDown = useCallback(
    (e) => {
      // IME confirm (Enter / 229 Process) must not send or queue.
      if (
        imeComposingRef.current ||
        e.isComposing ||
        e.nativeEvent?.isComposing ||
        e.key === "Process" ||
        e.keyCode === 229
      ) {
        return;
      }
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        if (composerLocked || actionParameter.activeAction) return;
        e.preventDefault();
        submitCurrent(false);
        return;
      }
      if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
        if (actionParameter.activeAction) {
          e.preventDefault();
          if (actionSubmissionRef.current) return;
          actionSubmissionRef.current = true;
          setActionSubmitting(true);
          setPaletteError("");
          runComposerAction(
            actionParameter.activeAction,
            onAction,
            actionParameter.parameterText,
          )
            .then(() => setActionParameter(createComposerState()))
            .catch((error) =>
              setPaletteError(error?.message || t("actionFailed")),
            )
            .finally(() => {
              actionSubmissionRef.current = false;
              setActionSubmitting(false);
            });
          return;
        }
        if (paletteOpen) {
          e.preventDefault();
          return;
        }
        e.preventDefault();
        submitCurrent();
        return;
      }
      if (paletteOpen && e.key === "Escape") {
        e.preventDefault();
        setPaletteOpen(false);
        return;
      }
      if (actionParameter.activeAction && e.key === "Escape") {
        e.preventDefault();
        setActionParameter((current) => cancelActionParameter(current));
        return;
      }
      if (e.key === "ArrowUp" && history.length > 0 && !paletteOpen) {
        e.preventDefault();
        if (historyIndex === -1) setDraftBeforeHistory(value);
        const next = Math.min(historyIndex + 1, history.length - 1);
        setHistoryIndex(next);
        setValue(history[next]);
        return;
      }
      if (e.key === "ArrowDown" && historyIndex !== -1 && !paletteOpen) {
        e.preventDefault();
        const next = historyIndex - 1;
        setHistoryIndex(next);
        setValue(next < 0 ? draftBeforeHistory : history[next]);
        return;
      }
      if (e.key === "Tab") {
        e.preventDefault();
      }
    },
    [
      value,
      history,
      historyIndex,
      draftBeforeHistory,
      submitCurrent,
      paletteOpen,
      actionParameter,
      onAction,
      composerLocked,
    ],
  );

  const handleInput = useCallback((e) => {
    const val = e.target.value;
    const cursor = e.target.selectionStart ?? val.length;
    mentionCursorRef.current = cursor;
    setValue(val);
    const slashQuery = parseComposerSlashQuery(val);
    if (slashQuery !== null) {
      setPaletteQuery(slashQuery);
      setPaletteSlashMode(true);
      setPaletteMentionMode(false);
      setPaletteOpen(true);
    } else {
      if (paletteSlashMode) {
        setPaletteSlashMode(false);
        setPaletteMentionMode(false);
      }
      const mentionQuery = parseComposerMentionQuery(val, cursor);
      if (mentionQuery !== null) {
        setPaletteQuery(mentionQuery);
        setPaletteMentionMode(true);
        setPaletteOpen(true);
      } else if (paletteMentionMode) {
        setPaletteOpen(false);
        setPaletteMentionMode(false);
      }
    }
    e.target.style.height = "auto";
    e.target.style.height = Math.min(e.target.scrollHeight, 160) + "px";
  }, [paletteSlashMode, paletteMentionMode]);

  const handleCommandSelect = useCallback(
    async (item) => {
      if (item?.kind === "file") {
        let nextCursor = mentionCursorRef.current;
        setValue((current) => {
          const result = removeComposerMentionToken(
            current,
            mentionCursorRef.current,
          );
          nextCursor = result.cursor;
          return result.text;
        });
        draftStore.addFileReference(sessionId, item.path, item.type);
        setPaletteOpen(false);
        setPaletteMentionMode(false);
        requestAnimationFrame(() => {
          textareaRef.current?.focus();
          textareaRef.current?.setSelectionRange(nextCursor, nextCursor);
        });
        return;
      }

      if (item?.kind === "skill") {
        if (defaultSkillNames.includes(item.name)) {
          setValue("");
          setPaletteOpen(false);
          textareaRef.current?.focus();
          return;
        }
        setSelectedSkills(
          (current) =>
            toggleComposerSkill(
              { selectedSkills: current },
              {
                name: item.name,
                description: item.description || "",
                contexts: item.contexts,
              },
            ).selectedSkills,
        );
        if (paletteSlashMode) setValue("");
        setPaletteOpen(false);
        setPaletteSlashMode(false);
        setPaletteMentionMode(false);
        textareaRef.current?.focus();
        return;
      }

      if (item?.kind === "command") {
        setValue(`/${item.name} `);
        setPaletteOpen(false);
        setPaletteSlashMode(false);
        setPaletteMentionMode(false);
        requestAnimationFrame(() => textareaRef.current?.focus());
        return;
      }

      if (item?.kind === "action") {
        if (inputLocked || item.disabled || actionSubmissionRef.current) return;
        if (paletteSlashMode) {
          setValue((current) => parseComposerSlashQuery(current) === null ? current : "");
        }
        setPaletteOpen(false);
        setPaletteSlashMode(false);
        setPaletteMentionMode(false);
        if (item.name === "capture") {
          setActionParameter((current) =>
            beginActionParameter(current, item.name),
          );
          textareaRef.current?.focus();
          return;
        }
        actionSubmissionRef.current = true;
        setPaletteError("");
        setActionSubmitting(true);
        try {
          onActionStart?.(item.name);
          await new Promise((resolve) => requestAnimationFrame(resolve));
          await runComposerAction(item.name, onAction);
        } catch (error) {
          setPaletteError(error?.message || t("actionFailed"));
        } finally {
          actionSubmissionRef.current = false;
          setActionSubmitting(false);
        }
        textareaRef.current?.focus();
        return;
      }
    },
    [defaultSkillNames, draftStore, inputLocked, onAction, onActionStart, paletteSlashMode, sessionId, textareaRef],
  );

  const removeSelectedSkill = useCallback((name) => {
    setSelectedSkills((current) =>
      current.filter((skill) => skill.name !== name),
    );
  }, []);

  const removeReferencedFile = useCallback((path) => {
    setReferencedFiles((current) =>
      current.filter((item) => item.path !== path),
    );
  }, []);

  const handleFiles = useCallback(
    async (fileList) => {
      const files = Array.from(fileList || []);
      if (!files.length || inputLocked) return;
      await draftStore.upload(sessionId, async () => {
        const prepared = [];
        for (const file of files.slice(0, 8)) {
          try {
            prepared.push(await compressImageFile(file));
          } catch {
            prepared.push(file);
          }
        }
        return api.uploadAttachments(sessionId, prepared);
      }, t("attachmentUploadFailed"));
      if (fileInputRef.current) fileInputRef.current.value = "";
      textareaRef.current?.focus();
    },
    [inputLocked, draftStore, sessionId],
  );

  const handlePaste = useCallback((event) => {
    if (actionParameter.activeAction) return;
    const files = Array.from(event.clipboardData?.files || []);
    if (!files.length) return;
    event.preventDefault();
    handleFiles(files);
  }, [actionParameter.activeAction, handleFiles]);

  const removeAttachment = useCallback((id) => {
    setAttachments((current) => current.filter((item) => item.id !== id));
  }, []);

  const loadScrapbookEntries = useCallback(async () => {
    setScrapbookLoading(true);
    try {
      const result = await api.fetchScrapbookEntries("");
      setScrapbookEntries(Array.isArray(result?.entries) ? result.entries : []);
    } catch {
      setScrapbookEntries([]);
    } finally {
      setScrapbookLoading(false);
    }
  }, []);

  const selectScrapbookEntry = useCallback(
    async (entryId) => {
      const entry = scrapbookEntries.find((item) => item.id === entryId);
      if (entry && isScrapbookAskBlocked(entry)) {
        setAttachmentError(t("scrapbookAskSummaryPending"));
        return;
      }
      const result = await api.buildScrapbookAskPayload(entryId);
      if (result?.error || !result?.payload) {
        setAttachmentError(result?.message || t("scrapbookAskSummaryPending"));
        return;
      }
      const attachment = Array.isArray(result.payload.attachments)
        ? result.payload.attachments[0]
        : null;
      setScrapbookContext(
        attachment
          ? {
              entryId,
              attachment,
              modelText: result.payload.modelText || "",
            }
          : null,
      );
      setAttachmentError("");
      setScrapbookPickerOpen(false);
    },
    [scrapbookEntries],
  );

  const removeScrapbookContext = useCallback(() => {
    setScrapbookContext(null);
  }, []);

  const openScrapbookEntry = useCallback(
    (entryId) => {
      const id = String(entryId || "").trim();
      if (!id) return;
      actions.openScrapbookEntry(id);
      setScrapbookPickerOpen(false);
    },
    [actions],
  );

  const toolbarRef = useRef(null);
  const [compactTools, setCompactTools] = useState(false);
  useEffect(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setCompactTools(entry.contentRect.width < 640));
    observer.observe(toolbar);
    return () => observer.disconnect();
  }, []);

  const notePicker = (
    <Popover
      open={scrapbookPickerOpen}
      onOpenChange={(open) => {
        if (inputLocked) return;
        setScrapbookPickerOpen(open);
        if (open) {
          setScrapbookQuery("");
          setScrapbookVisibleCount(SCRAPBOOK_PICKER_PAGE_SIZE);
          loadScrapbookEntries();
        }
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          className="border-0 bg-transparent text-(--text-secondary) min-w-8 h-8 rounded-md inline-flex items-center justify-center shrink-0 cursor-pointer transition-colors hover:bg-transparent hover:text-(--text-primary) data-[state=open]:bg-transparent data-[state=open]:text-(--text-primary)"
          title={t("composerAddNote")}
          aria-label={t("composerAddNote")}
          disabled={inputLocked}
        >
          <Notebook size={14} />
          {compactTools && <span className="ml-2 text-xs">{t("composerAddNote")}</span>}
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={8}
        className="w-96 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl p-0"
      >
        <div className="border-b border-(--border-default) bg-(--bg-primary) px-3 py-3">
          <div className="flex items-center justify-between gap-3">
            <div className="text-[13px] font-medium text-(--text-primary)">
              {t("scrapbook")}
            </div>
            <div className="shrink-0 rounded-full border border-(--border-default) bg-(--bg-subtle) px-2 py-0.5 text-[10px] font-medium text-(--text-muted)">
              {filteredScrapbookEntries.length}
            </div>
          </div>
          <div className="mt-1 text-[11px] leading-5 text-(--text-muted)">
            {t("scrapbookPickerHelp")}
          </div>
          <label className="group scrapbook-picker-search-shell mt-3 flex items-center gap-2.5 rounded-xl border border-(--border-default) bg-(--bg-secondary) px-3 py-0.5 transition-[border-color,background-color,box-shadow] hover:border-(--border-strong) hover:bg-(--bg-primary) focus-within:border-(--border-strong) focus-within:bg-(--bg-primary) focus-within:shadow-[0_0_0_3px_color-mix(in_srgb,var(--text-primary)_7%,transparent)]">
            <MagnifyingGlass
              size={14}
              className="shrink-0 text-(--text-muted) transition-colors group-focus-within:text-(--text-secondary)"
            />
            <input
              type="text"
              inputMode="search"
              autoComplete="off"
              value={scrapbookQuery}
              onChange={(event) => {
                setScrapbookQuery(event.target.value);
                setScrapbookVisibleCount(SCRAPBOOK_PICKER_PAGE_SIZE);
              }}
              placeholder={t("scrapbookSearchPlaceholder")}
              aria-label={t("scrapbookSearchPlaceholder")}
              className="scrapbook-picker-search h-9 min-w-0 flex-1 appearance-none border-0 bg-transparent p-0 text-[12px] text-(--text-primary) shadow-none outline-none ring-0 cursor-text placeholder:text-(--text-muted) focus:outline-none focus:ring-0 focus-visible:outline-none focus-visible:ring-0"
            />
          </label>
        </div>
        <div className="flex max-h-96 flex-col gap-2 overflow-y-auto p-2">
          {scrapbookLoading ? (
            <div className="rounded-lg border border-dashed border-(--border-default) px-3 py-6 text-center text-[12px] text-(--text-muted)">
              {t("scrapbookLoading")}
            </div>
          ) : filteredScrapbookEntries.length === 0 ? (
            <div className="rounded-lg border border-dashed border-(--border-default) px-3 py-6 text-center text-[12px] text-(--text-muted)">
              {t("scrapbookEmpty")}
            </div>
          ) : (
            <>
              {visibleScrapbookEntries.map(({ entry, preview }) => {
                const askBlocked = isScrapbookAskBlocked(entry);
                return (
                  <div
                    key={entry.id}
                    className={cn(
                      "group relative flex w-full min-w-0 shrink-0 items-stretch gap-1 overflow-hidden rounded-xl border px-1 py-1 transition-[background-color,box-shadow,transform] duration-150",
                      askBlocked
                        ? "opacity-60"
                        : scrapbookContext?.entryId === entry.id
                          ? "border-(--border-strong) bg-(--selected-bg)"
                          : "border-transparent hover:bg-(--bg-hover)",
                    )}
                  >
                    <button
                      type="button"
                      disabled={askBlocked}
                      className={cn(
                        "flex min-w-0 flex-1 flex-col items-stretch gap-1.5 rounded-lg px-2 py-2 text-left",
                        askBlocked
                          ? "cursor-not-allowed"
                          : "hover:bg-(--bg-hover)",
                      )}
                      onClick={() => selectScrapbookEntry(entry.id)}
                    >
                      <div className="flex w-full min-w-0 items-start justify-between gap-2">
                        <span className="min-w-0 flex-1 truncate text-[12px] font-medium leading-5 text-(--text-primary)">
                          {entry.title ||
                            entry.sourceUrl ||
                            t("scrapbookUntitled")}
                        </span>
                        {scrapbookContext?.entryId === entry.id ? (
                          <span className="shrink-0 rounded-full bg-(--bg-hover) px-2 py-0.5 text-[10px] font-medium leading-5 text-(--text-secondary)">
                            {t("scrapbookPickerActive")}
                          </span>
                        ) : askBlocked ? (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-(--bg-hover) px-2 py-0.5 text-[10px] font-medium leading-5 text-(--text-muted)">
                            <CircleNotch
                              size={10}
                              className="animate-spin"
                            />
                            {t("scrapbookSummarizing")}
                          </span>
                        ) : null}
                      </div>
                      <div className="min-w-0 w-full truncate text-[12px] leading-5 text-(--text-muted)">
                        {preview || t("scrapbookNoContent")}
                      </div>
                    </button>
                    <button
                      type="button"
                      className="inline-flex size-8 shrink-0 items-center justify-center self-center rounded-lg text-(--text-muted) transition-colors hover:bg-(--bg-hover) hover:text-(--text-primary)"
                      title={t("scrapbookOpenEntry")}
                      aria-label={`${t("scrapbookOpenEntry")}: ${entry.title || entry.sourceUrl || t("scrapbookUntitled")}`}
                      onClick={() => openScrapbookEntry(entry.id)}
                    >
                      <ArrowSquareOut size={15} />
                    </button>
                  </div>
                );
              })}
              {hasMoreScrapbookEntries ? (
                <button
                  type="button"
                  className="shrink-0 rounded-xl px-3 py-2 text-[12px] text-(--text-secondary) transition-colors hover:bg-(--bg-hover) hover:text-(--text-primary)"
                  onClick={() =>
                    setScrapbookVisibleCount(
                      (current) => current + SCRAPBOOK_PICKER_PAGE_SIZE,
                    )
                  }
                >
                  {t("scrapbookShowMore")}
                  {` · ${filteredScrapbookEntries.length - visibleScrapbookEntries.length}`}
                </button>
              ) : null}
            </>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
  const secondaryTools = (
    <>
      <ReasoningQuickControl
        key={sessionId}
        sessionId={sessionId}
        enabled={reasoningEnabled}
        auto={reasoningAuto}
        effort={reasoningEffort}
        modelProfilesEnabled={rs.modelProfilesEnabled === true}
        reasoningByPurpose={rs.reasoningByPurpose}
        disabled={inputLocked}
      />
      {sandboxUiEnabled || approvalUiEnabled ? (
        <AccessShuttle
          sessionId={rs.sessionId}
          sandboxMode={sandboxMode}
          sandboxAvailability={rs.sandboxAvailability || null}
          showSandbox={sandboxUiEnabled}
          onSandboxChange={actions.setSandboxMode}
          approvalMode={approvalMode}
          showApproval={approvalUiEnabled}
          disabled={inputLocked}
        />
      ) : null}

      <SoulQuickSwitch disabled={inputLocked} mode={mode} soulsRevision={soulsRevision} />
    </>
  );

  return (
    <div className="w-full relative">
      <ActionSkillPalette
        query={paletteQuery}
        error={paletteError}
        onQueryChange={setPaletteQuery}
        onSelect={handleCommandSelect}
        visible={paletteOpen}
        projectDirs={projectDirs}
        defaultSkillNames={defaultSkillNames}
        mode={mode}
        hasConversation={hasConversation}
        sessionId={sessionId}
        slashMode={paletteSlashMode}
        mentionMode={paletteMentionMode}
        onClose={() => {
          setPaletteOpen(false);
          setPaletteSlashMode(false);
          setPaletteMentionMode(false);
        }}
      />
      <div
        className={cn(
          "codemini-input-shell flex flex-col gap-2 px-2 py-2 sm:px-2.5",
          busy && "codemini-input-shell--busy",
        )}
      >
        {pendingQueueItems.length > 0 && (
          <div className="codemini-input-queue">
            <div className="codemini-input-queue-meta">
              <span>
                {t("queuePendingHint")}
                {pendingQueueItems.length > 1
                  ? ` · ${t("queueMore").replace(
                      "{{count}}",
                      String(pendingQueueItems.length - 1),
                    )}`
                  : ""}
              </span>
            </div>
            <div className="codemini-input-queue-list">
              {pendingQueueItems.map((item, index) => {
                const text =
                  typeof item === "string" ? item : String(item?.text || "");
                const isNext = index === 0;
                return (
                  <div
                    key={`${index}-${text}`}
                    className={cn(
                      "codemini-input-queue-item",
                      isNext && "codemini-input-queue-item--next",
                    )}
                    title={text}
                  >
                    <span className="codemini-input-queue-dot" aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate">{text}</span>
                    <div className="codemini-input-queue-actions">
                      <button
                        type="button"
                        className="codemini-input-queue-action"
                        title={t("queueMoveUp")}
                        aria-label={t("queueMoveUp")}
                        disabled={index === 0}
                        onClick={() => actions.moveQueuedPrompt?.(index, -1)}
                      >
                        <CaretUp size={12} />
                      </button>
                      <button
                        type="button"
                        className="codemini-input-queue-action"
                        title={t("queueMoveDown")}
                        aria-label={t("queueMoveDown")}
                        disabled={index === pendingQueueItems.length - 1}
                        onClick={() => actions.moveQueuedPrompt?.(index, 1)}
                      >
                        <CaretDown size={12} />
                      </button>
                      <button
                        type="button"
                        className="codemini-input-queue-action"
                        title={t("queueJumpTitle")}
                        aria-label={t("queueJump")}
                        onClick={() => actions.jumpQueuedPrompt?.(index)}
                      >
                        <ArrowUp size={12} />
                      </button>
                      <button
                        type="button"
                        className="codemini-input-queue-action"
                        title={t("queueRemove")}
                        aria-label={t("queueRemove")}
                        onClick={() => actions.removeQueuedPrompt?.(index)}
                      >
                        <X size={12} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
        {(referencedFiles.length > 0 ||
          selectedSkills.length > 0 ||
          visibleDefaultSkillNames.length > 0 ||
          attachments.length > 0 ||
          scrapbookContext ||
          attachmentError ||
          uploadingAttachments) && (
          <div className="flex flex-wrap items-center gap-1.5">
            {referencedFiles.map((item) => (
              <span
                key={item.path}
                className="codemini-input-chip inline-flex max-w-full items-center gap-1.5 px-2 py-1 text-[12px] text-(--text-secondary)"
                title={formatComposerFileMention(item.path)}
              >
                <WorkspaceReferenceIcon item={item} />
                <span className="max-w-[180px] truncate font-mono text-(--text-primary)">
                  {item.name}
                </span>
                {item.dir ? (
                  <span className="max-w-[180px] truncate font-mono text-[11px] text-(--text-muted)">
                    ({item.dir})
                  </span>
                ) : null}
                <button
                  type="button"
                  className="ml-0.5 inline-flex size-4 items-center justify-center rounded hover:bg-(--bg-hover) hover:text-(--text-primary)"
                  onClick={() => removeReferencedFile(item.path)}
                  title={t("removeReferencedFile")}
                  aria-label={`${t("removeReferencedFile")}: ${item.path}`}
                  disabled={inputLocked}
                >
                  <X size={11} />
                </button>
              </span>
            ))}
            {visibleDefaultSkillNames.map((name) => (
              <span
                key={`default-${name}`}
                className="codemini-input-chip inline-flex max-w-full items-center gap-1.5 px-2 py-1 text-[12px] text-(--text-secondary)"
                title={`${t("composerDefaultSkill")}: ${name}`}
              >
                <Hammer size={14} className="shrink-0" />
                <span className="max-w-[180px] truncate font-mono">{name}</span>
                <span className="text-[10px] uppercase text-(--text-muted)">
                  {t("composerDefault")}
                </span>
                <button
                  type="button"
                  className="ml-0.5 inline-flex size-4 items-center justify-center rounded hover:bg-(--bg-hover) hover:text-(--text-primary)"
                  onClick={() => removeDefaultSkill(name)}
                  title={t("removeLoadedSkill")}
                  aria-label={`${t("removeLoadedSkill")}: ${name}`}
                  disabled={inputLocked}
                >
                  <X size={11} />
                </button>
              </span>
            ))}
            {selectedSkills.map((selectedSkill) => (
              <span
                key={selectedSkill.name}
                className="codemini-input-chip codemini-input-chip--selected inline-flex max-w-full items-center gap-1.5 px-2 py-1 text-[12px] text-accent-purple"
                title={selectedSkill.description || selectedSkill.name}
              >
                <Hammer size={14} className="shrink-0" />
                <span className="max-w-[180px] truncate">
                  {selectedSkill.name}
                </span>
                <button
                  type="button"
                  className="ml-0.5 inline-flex size-4 items-center justify-center rounded hover:bg-(--bg-hover) hover:text-(--text-primary)"
                  onClick={() => removeSelectedSkill(selectedSkill.name)}
                  title={t("removeLoadedSkill")}
                  aria-label={`${t("removeLoadedSkill")}: ${selectedSkill.name}`}
                  disabled={inputLocked}
                >
                  <X size={11} />
                </button>
              </span>
            ))}
            {attachments.map((item) => {
              const Icon = item.kind === "image" ? ImageSquare : FileText;
              return (
                <span
                  key={item.id}
                  className="codemini-input-chip inline-flex max-w-full items-center gap-1.5 px-2 py-1 text-[12px] text-(--text-secondary)"
                  title={`${item.name} (${compactBytes(item.size)})`}
                >
                  <Icon size={14} className="shrink-0" />
                  <span className="max-w-[180px] truncate">{item.name}</span>
                  <span className="shrink-0 text-(--text-muted)">
                    {compactBytes(item.size)}
                  </span>
                  <button
                    type="button"
                    className="ml-0.5 inline-flex size-4 items-center justify-center rounded hover:bg-(--bg-hover) hover:text-(--text-primary)"
                    onClick={() => removeAttachment(item.id)}
                    title={t("removeAttachment")}
                    aria-label={`${t("removeAttachment")}: ${item.name}`}
                    disabled={inputLocked}
                  >
                    <X size={11} />
                  </button>
                </span>
              );
            })}
            {scrapbookContext?.attachment ? (
              <span className="codemini-input-chip inline-flex max-w-full items-center gap-1.5 px-2 py-1 text-[12px] text-(--text-secondary)">
                <button
                  type="button"
                  className="inline-flex min-w-0 items-center gap-1.5 text-left transition-colors hover:text-(--text-primary)"
                  title={t("scrapbookOpenEntry")}
                  aria-label={`${t("scrapbookOpenEntry")}: ${scrapbookContext.attachment.name}`}
                  onClick={() => openScrapbookEntry(scrapbookContext.entryId)}
                >
                  <Notebook size={14} className="shrink-0" />
                  <span className="max-w-[180px] truncate">
                    {scrapbookContext.attachment.name}
                  </span>
                  <ArrowSquareOut size={11} className="shrink-0 opacity-70" />
                </button>
                <button
                  type="button"
                  className="ml-0.5 inline-flex size-4 items-center justify-center rounded hover:bg-(--bg-hover) hover:text-(--text-primary)"
                  onClick={removeScrapbookContext}
                  title={t("composerRemoveNote")}
                  aria-label={`${t("composerRemoveNote")}: ${scrapbookContext.attachment.name}`}
                  disabled={inputLocked}
                >
                  <X size={11} />
                </button>
              </span>
            ) : null}
            {uploadingAttachments && (
              <span className="text-[12px] text-(--text-muted)">
                {t("attachmentUploading")}
              </span>
            )}
            {attachmentError && (
              <span className="text-[12px] text-(--accent-red)">
                {attachmentError}
              </span>
            )}
          </div>
        )}
        <div className="flex min-h-[42px]">
          <textarea
            ref={textareaRef}
            value={
              actionParameter.activeAction
                ? actionParameter.parameterText
                : value
            }
            onChange={
              actionParameter.activeAction
                ? (event) =>
                    setActionParameter((current) => ({
                      ...current,
                      parameterText: event.target.value,
                    }))
                : handleInput
            }
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            onCompositionStart={() => {
              imeComposingRef.current = true;
            }}
            onCompositionEnd={() => {
              // Chrome fires the confirming Enter after compositionend with
              // isComposing=false; keep the guard until that keydown passes.
              imeComposingRef.current = true;
              window.setTimeout(() => {
                imeComposingRef.current = false;
              }, 0);
            }}
            placeholder={
              actionParameter.activeAction === "capture"
                ? t("composerCapturePlaceholder")
                : busy
                  ? t("queueWhileBusy")
                  : disabled
                    ? disabledReason || t("inputDisabled")
                    : t(isGeneralChat ? "sendMessageToCodemini" : "projectMessagePlaceholder")
            }
            disabled={composerLocked}
            aria-label={t(isGeneralChat ? "sendMessageToCodemini" : "projectMessagePlaceholder")}
            rows={1}
            className="flex-1 min-w-0 resize-none border-0 outline-none bg-transparent text-(--text-primary) min-h-[38px] max-h-[150px] p-1 leading-[1.65] text-[15px] placeholder:text-(--text-muted) cursor-text disabled:opacity-50 disabled:cursor-not-allowed"
            style={{ height: "auto" }}
          />
        </div>
        <div ref={toolbarRef} className="flex items-end gap-1.5 min-h-8 flex-wrap">
          <div className="flex min-w-0 flex-1 basis-auto items-end gap-1.5 flex-wrap">
            <button
              type="button"
              className="border-0 bg-transparent text-(--text-secondary) min-w-8 h-8 rounded-md inline-flex items-center justify-center shrink-0 cursor-pointer transition-colors hover:bg-transparent hover:text-(--text-primary)"
              title={t("addActionOrSkill")}
              aria-label={t("addActionOrSkill")}
              disabled={inputLocked}
              onClick={() => {
                setPaletteQuery("");
                setPaletteSlashMode(false);
                setPaletteMentionMode(false);
                setPaletteOpen((open) => !open);
              }}
            >
              <Plus size={14} />
            </button>
            <button
              type="button"
              className="border-0 bg-transparent text-(--text-secondary) min-w-8 h-8 rounded-md inline-flex items-center justify-center shrink-0 cursor-pointer transition-colors hover:bg-transparent hover:text-(--text-primary)"
              title={t("addAttachment")}
              aria-label={t("addAttachment")}
              disabled={inputLocked}
              onClick={() => fileInputRef.current?.click()}
            >
              <Paperclip size={14} />
            </button>
            {!compactTools && notePicker}
            <GoalComposer
              key={sessionId}
              disabled={composerLocked || busy}
              initialObjective={value}
              onSubmit={(goalState, onAccepted) => submitCurrent(false, goalState, onAccepted)}
            />
            <input
              ref={fileInputRef}
              type="file"
              className="hidden"
              accept={ATTACHMENT_ACCEPT}
              multiple
              onChange={(event) => handleFiles(event.target.files)}
            />
            <ModeSelector
              sessionId={rs.sessionId}
              current={mode}
              crewActive={!!rs.crewActive}
              crewDirtyCount={rs.crewDirtyCount || 0}
              disabled={inputLocked}
            />
            {compactTools ? (
              <Popover key={sessionId} onOpenChange={(open) => {
                if (!open) setScrapbookPickerOpen(false);
              }}>
                <PopoverTrigger asChild>
                  <button type="button" className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-(--text-secondary) hover:text-(--text-primary)" disabled={inputLocked} aria-label={t("composerMore")}>
                    <DotsThree size={16} />
                  </button>
                </PopoverTrigger>
                <PopoverContent side="top" align="end" aria-label={t("composerMore")} className="flex w-fit max-w-[calc(100vw-2rem)] flex-col items-start gap-1 p-2 [&>button]:w-full [&>button]:justify-start">
                  {notePicker}
                  {secondaryTools}
                </PopoverContent>
              </Popover>
            ) : secondaryTools}
          </div>
          <div className="flex items-end gap-1.5 ml-auto shrink-0">
            {/* <button type="button" className="border-0 bg-transparent text-(--text-muted) w-auto px-2 h-[30px] rounded-lg inline-flex items-center justify-center gap-1 shrink-0 cursor-pointer text-[12px] whitespace-nowrap hover:bg-(--bg-hover) hover:text-(--text-primary)" title="模型">
              <span className={cn('truncate', !rs.model && 'opacity-50')}>{rs.model || '加载中'}</span>
              <CaretDown size={11} />
            </button> */}
            {busy ? (
              <button
                type="button"
                className="border-0 text-(--accent-red) min-w-8 h-8 rounded-md inline-flex items-center justify-center shrink-0 cursor-pointer bg-(--accent-red-bg) transition-opacity hover:opacity-80"
                onClick={onAbort}
                title={t("abort")}
                aria-label={t("abort")}
              >
                <Minus size={14} />
              </button>
            ) : (
              <button
                type="button"
                className={cn(
                  "border-0 min-w-8 w-8 h-8 rounded-md inline-flex items-center justify-center shrink-0 cursor-pointer transition-all",
                  hasComposerContent && !inputLocked
                    ? "bg-(--text-primary) text-(--bg-primary) hover:opacity-85"
                    : "bg-(--text-muted)/25 text-(--text-muted) cursor-not-allowed",
                )}
                onClick={() => submitCurrent(false)}
                disabled={!hasComposerContent || inputLocked}
                title={t("sending")}
                aria-label={t("sending")}
              >
                <ArrowUp size={16} />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

import { memo, startTransition, useEffect, useId, useState, useMemo, useRef } from "react";
import { PatchDiff } from "@pierre/diffs/react";
import { usePatchThemeType } from "@/hooks/use-patch-theme.js";
import { ToolCard } from "./ToolCard";
import { PlanToolCardGroup } from "./PlanToolCard.jsx";
import { CodeOutputPreview } from "@/components/beautiful-ui/CodeBlockFrame.jsx";
import { GoalMessageCard } from "@/components/GoalComposer.jsx";
import {
  DisclosureLeading,
  DisclosureRowButton,
} from "./DisclosureLeading.jsx";
import { UsageBadge } from "./UsageBadge.jsx";
import { isCreatePlanCard, isDelegationCard } from "@/lib/plan-ui-state.js";
import {
  isHtmlArtifactCard,
  isRequestUserInputCard,
} from "@/lib/tool-card-display.js";
import { formatToolGroupSummaryLabel } from "@/lib/tool-group-summary.js";
import { StreamdownRenderer } from "./StreamdownRenderer";
import { EmbedBanner } from "./EmbedBanner.jsx";
import { ReplyCopyIcon, ReplyRetryIcon } from "@/components/beautiful-ui/ReplyActionIcons.jsx";
import {
  ImagePreviewDialog,
  MarkdownLightboxImage,
} from "./MarkdownLightboxImage.jsx";
import { collectMessageEmbeds } from "@/lib/message-embeds.js";
import { buildRenderGroups } from "@/lib/message-render-groups.js";
import {
  findLatestPinnedProcess,
  isPinnedThinking,
  isTodoCard,
  layoutAnswerProcessWithPlans,
  PROCESS_PAGE_SIZE,
  timelinePages,
  processRows,
  visibleProcessPageNumbers,
  splitProcessToolGroups,
} from "@/lib/answer-process.js";
import {
  shouldShowCrewModeFileChanges,
  shouldSuppressCrewTaskTodos,
} from "@/lib/crew-ui-state.js";
import { TodoList } from "./TodoList";
import { ConfirmDialog } from "@/components/ConfirmDialog.jsx";
import { FileTypeIcon } from "@/components/FileTypeIcon.jsx";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { splitEmojiTitle } from "@/lib/emoji-title.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  LinearRing,
  ResponseLoader,
  SessionOrb,
  Spinner,
} from "@/components/ui/spinner";
import { Badge } from "@/components/ui/badge";
import {
  Attachment,
  AttachmentContent,
  AttachmentDescription,
  AttachmentGroup,
  AttachmentMedia,
  AttachmentTitle,
  AttachmentTrigger,
} from "@/components/ui/attachment";
import { cn } from "@/lib/utils";
import {
  isManualSkillCommand,
  parseUserSkillPrompt,
  userSkillChipBadges,
} from "@/lib/user-skill-prompt.js";
import { formatTimestamp } from "../../utils/time.js";
import { isVisualFeedbackUserMessage } from "@/lib/visual-feedback-message.js";
import { getLocale, t } from "../../i18n/index.js";
import {
  hookEventI18nKey,
  isHookSegment,
  parseLegacyHookSegmentName,
} from "../../../shared/hook-ui.js";

import * as api from "@/hooks/use-api.js";
import { useRotatingLabel } from "@/hooks/use-rotating-label.js";
import { executionModeSkillContext } from "@/lib/skill-visibility.js";
import {
  useAppActions,
  useCrewActive,
  useCurrentSessionId,
  useRuntimeMode,
} from "@/context/app-context.jsx";
import { parseScrapbookEntryId } from "@/lib/message-context-parsers.js";
import {
  collectFileChangePatch,
  canShowFileChangeUndo,
  fileChangeCountLabel,
  fileChangeDiffOptions,
  prepareFileChangeDiff,
  resolveFileChangeSequenceAction,
  splitFileChangePath,
  fileChangePage,
} from "@/lib/file-change-preview.js";
import { ROLE_BADGE_CLASS, ROLE_PILLS } from "./PlanProgress.jsx";
import { PlanStepStatusGlyph } from "@/components/plan-step-icons.jsx";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  ArrowCounterClockwise,
  Undo,
  ArrowSquareOut,
  Brain,
  CaretDown,
  CaretLeft,
  CaretRight,
  Check,
  CheckCircle,
  Copy,
  FileText,
  FolderOpen,
  GitBranch,
  Hammer,
  Moon,
  Notebook,
  Play,
  SkipBack,
  SkipForward,
  XCircle,
} from "@/lib/icons";

const NEUTRAL_ROLE_BADGE =
  "border-(--border-default) bg-(--bg-secondary) text-(--text-secondary)";

const ROLE_STYLES = {
  you: {
    badge: NEUTRAL_ROLE_BADGE,
    label: "You",
  },
  general: {
    badge: NEUTRAL_ROLE_BADGE,
    label: "Codemini",
  },
  coder: {
    badge: NEUTRAL_ROLE_BADGE,
    label: "Coder",
  },
  explorer: {
    badge: NEUTRAL_ROLE_BADGE,
    label: "Explorer",
  },
  architect: {
    badge: NEUTRAL_ROLE_BADGE,
    label: "Architect",
  },
  refactorer: {
    badge: NEUTRAL_ROLE_BADGE,
    label: "Refactorer",
  },
  writer: {
    badge: NEUTRAL_ROLE_BADGE,
    label: "Writer",
  },
  advisor: {
    badge: NEUTRAL_ROLE_BADGE,
    label: "Advisor",
  },
  planner: {
    badge: NEUTRAL_ROLE_BADGE,
    label: "Planner",
  },
  reviewer: {
    badge: NEUTRAL_ROLE_BADGE,
    label: "Reviewer",
  },
  tester: {
    badge: NEUTRAL_ROLE_BADGE,
    label: "Tester",
  },
  debugger: {
    badge: NEUTRAL_ROLE_BADGE,
    label: "Debugger",
  },
  summarizer: {
    badge: NEUTRAL_ROLE_BADGE,
    label: "Summarizer",
  },
  "plan-overview": {
    badge: NEUTRAL_ROLE_BADGE,
    label: "Plan",
  },
  system: {
    badge: NEUTRAL_ROLE_BADGE,
    label: "System",
  },
  error: {
    badge:
      "border-[color-mix(in_srgb,var(--accent-red)_28%,transparent)] bg-[color-mix(in_srgb,var(--accent-red-bg)_55%,transparent)] text-(--accent-red)",
    label: "Error",
  },
  pending: {
    badge: NEUTRAL_ROLE_BADGE,
    label: "Pending",
  },
};

const SKILL_DOT_STYLES = {
  running: "bg-(--accent-orange)",
  done: "bg-(--accent-green)",
  error: "bg-(--accent-red)",
  blocked: "bg-(--accent-orange)",
  always: "bg-(--accent-green)",
};

const PROCESS_META_CLASS = "msg-process-meta";

function compactBytes(bytes = 0) {
  const value = Number(bytes || 0);
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  if (value < 1024) return `${Math.round(value)} B`;
  if (value < 1024 * 1024) return `${Math.round(value / 102.4) / 10} KB`;
  return `${Math.round(value / 1024 / 102.4) / 10} MB`;
}

function formatProcessDuration(ms) {
  const value = Number(ms);
  if (!Number.isFinite(value) || value <= 0) return "";
  const totalSeconds = Math.max(1, Math.round(value / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

function resolveHintPhrases(listKey, fallbackKey) {
  const hints = t(listKey);
  if (Array.isArray(hints) && hints.length) return hints;
  const fallback = t(fallbackKey);
  return fallback ? [fallback] : [];
}

function resolveModeHintPhrases(kind, mode = "normal") {
  const context = executionModeSkillContext(mode);
  const coding = context === "coding";
  if (kind === "tooling") {
    return resolveHintPhrases(
      coding ? "toolingHintsCoding" : "toolingHintsDaily",
      "tooling",
    );
  }
  return resolveHintPhrases(
    coding ? "thinkingNowHintsCoding" : "thinkingNowHintsDaily",
    "thinkingNow",
  );
}

function RotatingStatusLabel({ phrases, active }) {
  const { label, visible } = useRotatingLabel(phrases, { active });
  return (
    <span className={cn("msg-process-rotating-label", !visible && "is-fading")}>
      {label}
    </span>
  );
}

function ThoughtBlock({ segment, pinnedOpen = false }) {
  const [open, setOpen] = useState(pinnedOpen);
  const runtimeMode = useRuntimeMode();
  const streaming = Boolean(segment.isStreaming);
  const thinkingPhrases = resolveModeHintPhrases("thinking", runtimeMode);
  const preview = open || streaming ? "" : segment.text.trim().replace(/\s+/g, " ");
  useEffect(() => {
    setOpen(pinnedOpen);
  }, [pinnedOpen]);

  return (
    <div className={cn("codemini-thinking-trace codemini-disclosure my-2", PROCESS_META_CLASS)}>
      <DisclosureRowButton
        className="codemini-process-trigger"
        open={open}
        onClick={() => setOpen((value) => !value)}
        icon={streaming ? <SessionOrb state="thinking" /> : <Brain size={14} />}
      >
        <span className={cn(
          streaming && "codemini-shimmer-label",
          preview && "shrink-0",
          preview && !streaming && "process-thought-label",
        )}>
          {streaming ? (
            <RotatingStatusLabel phrases={thinkingPhrases} active />
          ) : t("thought")}
          {preview ? (getLocale() === "zh" ? "：" : ":") : null}
        </span>
        {preview ? (
          <span className="msg-process-meta__detail min-w-0 truncate text-xs font-normal">
            {renderInlineMarkdownPreview(preview)}
          </span>
        ) : null}
      </DisclosureRowButton>
      {open && (
        <div className="codemini-disclosure-body codemini-thinking-body">
          <StreamdownRenderer
            text={segment.text}
            streaming={streaming}
            animate={false}
            className="msg-process-thought-body text-[13px] leading-5"
            inlineEmbeds={false}
            showImages={false}
          />
        </div>
      )}
    </div>
  );
}

function renderInlineMarkdownPreview(text) {
  const value = String(text || "")
    .replace(/^\s{0,3}#{1,6}\s+/, "")
    .replace(/^\s*[-*+]\s+/, "")
    .trim();
  const parts = [];
  const pattern = /(\*\*([^*]+)\*\*|`([^`]+)`)/g;
  let lastIndex = 0;
  let match;
  while ((match = pattern.exec(value))) {
    if (match.index > lastIndex) {
      parts.push(value.slice(lastIndex, match.index));
    }
    if (match[2]) {
      parts.push(
        <strong
          key={`strong-${match.index}`}
          className="font-semibold text-current"
        >
          {match[2]}
        </strong>,
      );
    } else if (match[3]) {
      parts.push(
        <code
          key={`code-${match.index}`}
          className="rounded bg-(--bg-tertiary) px-1 py-0.5 font-mono text-[0.92em] text-current"
        >
          {match[3]}
        </code>,
      );
    }
    lastIndex = pattern.lastIndex;
  }
  if (lastIndex < value.length) {
    parts.push(value.slice(lastIndex));
  }
  return parts.length ? parts : value;
}

function HandoffBlock({ segment }) {
  const [open, setOpen] = useState(false);
  const text = String(segment?.text || "").trim();
  if (!text) return null;
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const firstLine =
    lines.find((line) => !/^(#{1,6}\s*)?[\w\s]+:\s*$/i.test(line)) ||
    lines[0] ||
    "";
  const preview =
    firstLine.length > 120
      ? `${firstLine.slice(0, 117).trimEnd()}...`
      : firstLine;

  return (
    <div className={cn("codemini-disclosure my-2", PROCESS_META_CLASS)}>
      <DisclosureRowButton
        open={open}
        onClick={() => setOpen((value) => !value)}
        icon={
          <span className="inline-block size-1.5 rounded-full bg-(--accent-blue)" />
        }
      >
        <span>Handoff</span>
        <span className="codemini-disclosure-sep" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-(--text-muted)">
          {renderInlineMarkdownPreview(preview)}
        </span>
      </DisclosureRowButton>
      {open && (
        <div className="codemini-disclosure-body">
          <StreamdownRenderer
            text={text}
            streaming={false}
            className="text-[13px] leading-5 text-(--text-secondary)"
          />
        </div>
      )}
    </div>
  );
}

function isProcessGroup(group) {
  return group?.type === "thinking" || group?.type === "tools";
}

function isProcessGroupRunning(group) {
  if (group?.type === "thinking") return group.isStreaming;
  if (group?.type === "tools") {
    return (group.cards || []).some((card) => card.status === "running");
  }
  return false;
}

function shouldCollapseProcessGroups(groups) {
  if (!groups.length || groups.some(group => group.type === "tools" || isProcessGroupRunning(group))) {
    return false;
  }
  return groups.length >= 4;
}

function collapseProcessGroups(groups, { disabled = false } = {}) {
  if (disabled) return groups;
  const collapsed = [];
  let pending = [];

  const flush = () => {
    if (!pending.length) return;
    if (pending.every((group) => group.type === "tools")) {
      collapsed.push({
        type: "tools",
        cards: pending.flatMap((group) => group.cards || []),
      });
      pending = [];
      return;
    }
    if (shouldCollapseProcessGroups(pending)) {
      collapsed.push({
        type: "process",
        groups: pending,
      });
    } else {
      collapsed.push(...pending);
    }
    pending = [];
  };

  for (const group of groups) {
    if (isProcessGroup(group)) {
      pending.push(group);
      continue;
    }
    flush();
    collapsed.push(group);
  }
  flush();
  return collapsed;
}

function getDreamNotice(text) {
  const value = String(text || "");
  if (value === "Dream triggered...") {
    return {
      status: "running",
      title: "Dream started",
      description: "Auto memory consolidation is running in the background.",
    };
  }
  if (value === "Dream complete") {
    return {
      status: "done",
      title: "Dream complete",
      description: "Memory consolidation finished.",
    };
  }
  if (value.startsWith("Dream done")) {
    return {
      status: "done",
      title: value,
      description: "Memory worker jobs were processed.",
    };
  }
  if (value.startsWith("Dream failed:")) {
    return {
      status: "error",
      title: "Dream failed",
      description:
        value.slice("Dream failed:".length).trim() || "Unknown error.",
    };
  }
  return null;
}

function DreamNotice({ notice }) {
  const showRing = notice.status === "running";
  const Icon =
    notice.status === "error"
      ? XCircle
      : notice.status === "done"
        ? CheckCircle
        : null;

  return (
    <div className="py-2 px-6">
      <div className="max-w-[860px] mx-auto flex justify-center">
        <div
          className={cn(
            "codemini-message-surface codemini-status-chip inline-flex max-w-full items-center gap-2 px-3 py-2 text-left text-xs",
            notice.status === "error"
              ? "border-(--accent-red)/30 bg-(--accent-red-bg) text-(--accent-red)"
              : "border-(--border-default) bg-(--bg-secondary) text-(--text-secondary)",
          )}
        >
          {showRing ? (
            <SessionOrb state="breathing" />
          ) : (
            <Icon
              size={14}
              className={cn(
                "shrink-0",
                notice.status === "done" && "text-(--accent-green)",
              )}
            />
          )}
          <div className="min-w-0">
            <div className="font-medium text-(--text-primary) truncate">
              {notice.title}
            </div>
            {notice.description && (
              <div className="mt-0.5 text-(--text-muted) truncate">
                {notice.description}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function ToolGroup({ cards }) {
  const planCards = cards.filter(isCreatePlanCard);
  const userInputCards = cards.filter(isRequestUserInputCard);
  const htmlArtifactCards = cards.filter(isHtmlArtifactCard);
  const otherCards = cards.filter(
    (card) =>
      !isCreatePlanCard(card) &&
      !isRequestUserInputCard(card) &&
      !isHtmlArtifactCard(card),
  );

  const delegationOnly = cards.length > 0 && cards.every(isDelegationCard);

  return (
    <div className={cn("codemini-disclosure my-2", PROCESS_META_CLASS)} data-delegation-group={delegationOnly ? "" : undefined}>
      <PlanToolCardGroup cards={planCards} Process={DelegatedWorkProcess} />
      {userInputCards.length > 0 && (
        <div
          className={cn("flex flex-col gap-2", planCards.length > 0 && "mt-4")}
        >
          {userInputCards.map((card) => (
            <ToolCard key={card.id} card={card} />
          ))}
        </div>
      )}
      {htmlArtifactCards.length > 0 && (
        <div
          className={cn(
            "flex flex-col gap-3",
            (planCards.length > 0 || userInputCards.length > 0) && "mt-3",
          )}
        >
          {htmlArtifactCards.map((card) => (
            <ToolCard key={card.id} card={card} collapsible={false} />
          ))}
        </div>
      )}
      {otherCards.length > 0 && (
        <div
          className={cn(
            "flex flex-col gap-2",
            planCards.length > 0 && "mt-4",
            (userInputCards.length > 0 || htmlArtifactCards.length > 0) && "mt-2",
          )}
        >
          {otherCards.map((card) => (
            <ToolCard key={card.id} card={card} />
          ))}
        </div>
      )}
    </div>
  );
}

function formatSkillNames(name = "") {
  return String(name || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => (item.startsWith("/") ? item : `/${item}`))
    .join(", ");
}

function localizeHookEventName(eventName = "") {
  const raw = String(eventName || "").trim();
  if (!raw) return "";
  const key = hookEventI18nKey(raw);
  const translated = t(key);
  return translated === key ? raw : translated;
}

function resolveHookDisplayFields(badge = {}) {
  if (badge?.event || badge?.sourceLabel) {
    return {
      event: String(badge.event || "").trim(),
      sourceLabel: String(badge.sourceLabel || badge.name || "").trim(),
      toolName: String(badge.toolName || "").trim(),
    };
  }
  const legacy = parseLegacyHookSegmentName(badge?.name);
  if (legacy) return legacy;
  return {
    event: "",
    sourceLabel: String(badge?.name || "").trim(),
    toolName: "",
  };
}

function formatHookActivityLabel(badge = {}) {
  const fields = resolveHookDisplayFields(badge);
  const eventLabel =
    localizeHookEventName(fields.event) || fields.event || t("hookActivity");
  const source = fields.sourceLabel || "hook";
  const detail = fields.toolName
    ? t("hookActivityDetailTool")
        .replace("{{event}}", eventLabel)
        .replace("{{tool}}", fields.toolName)
        .replace("{{source}}", source)
    : t("hookActivityDetail")
        .replace("{{event}}", eventLabel)
        .replace("{{source}}", source);

  if (badge?.status === "running") {
    return t("hookActivityRunning").replace("{{detail}}", detail);
  }
  if (badge?.status === "error") {
    return t("hookActivityFailed").replace("{{detail}}", detail);
  }
  return t("hookActivityDone").replace("{{detail}}", detail);
}

function skillActivityLabel(badge) {
  if (isHookSegment(badge)) {
    return formatHookActivityLabel(badge);
  }
  const names = formatSkillNames(badge?.name);
  if (badge?.status === "running") {
    return t("skillUsing").replace("{{name}}", names);
  }
  if (badge?.status === "error") {
    return t("skillFailed").replace("{{name}}", names);
  }
  if (badge?.status === "always") {
    return t("skillAlwaysLoaded").replace("{{names}}", names);
  }
  return t("skillUsed").replace("{{name}}", names);
}

function activityKindLabel(badge) {
  return isHookSegment(badge) ? t("hookActivity") : t("skillActivity");
}

function SkillStatusDot({ status }) {
  if (status === "running") {
    return <Spinner className="loading-dots--tool" aria-hidden="true" />;
  }
  return (
    <span
      aria-hidden="true"
      className={cn(
        "size-1.5 rounded-full",
        SKILL_DOT_STYLES[status] || SKILL_DOT_STYLES.done,
      )}
    />
  );
}

function hookDurationLabel(badge = {}) {
  const startedAt = Date.parse(badge.startedAt || "");
  const endedAt = Date.parse(badge.endedAt || "");
  if (!Number.isFinite(startedAt) || !Number.isFinite(endedAt)) return "";
  return formatProcessDuration(endedAt - startedAt);
}

function hookResultLabel(status = "done") {
  if (status === "running") return t("hookDetailsRunning");
  if (status === "error") return t("hookDetailsFailed");
  return t("hookDetailsDone");
}

function SkillActivityRow({ badge, className }) {
  const [open, setOpen] = useState(false);
  if (!badge?.name) return null;

  const isHook = isHookSegment(badge);
  const duration = isHook ? hookDurationLabel(badge) : "";
  const hasDetails = isHook && Boolean(
    badge.command || badge.matcher || duration || badge.reason || badge.summary,
  );
  const label = skillActivityLabel(badge);
  const icon = <SkillStatusDot status={badge.status} />;
  const content = (
    <>
      <span className="shrink-0">{activityKindLabel(badge)}</span>
      <span className="codemini-tool-chip min-w-0 truncate text-xs text-(--text-secondary)" title={label}>
        {label}
      </span>
    </>
  );

  return (
    <div className={cn("codemini-disclosure", className)}>
      {hasDetails ? (
        <DisclosureRowButton
          className="codemini-process-trigger"
          open={open}
          onClick={() => setOpen((value) => !value)}
          icon={icon}
        >
          {content}
        </DisclosureRowButton>
      ) : (
        <div className="codemini-disclosure-row msg-process-row codemini-process-trigger">
          <DisclosureLeading expandable={false}>{icon}</DisclosureLeading>
          {content}
        </div>
      )}
      {open && hasDetails ? (
        <div className="codemini-disclosure-tree">
          {badge.command ? (
            <CodeOutputPreview label={t("hookDetailsCommand")} content={badge.command} wrap />
          ) : null}
          <div className="codemini-disclosure-payload space-y-2.5 px-3 py-2.5 text-xs leading-5 text-(--text-secondary)">
            <dl className="grid min-w-0 gap-2.5">
              <div className="flex flex-wrap gap-x-5 gap-y-1">
                <div className="flex gap-2">
                  <dt className="text-(--text-muted)">{t("hookDetailsResult")}</dt>
                  <dd>{hookResultLabel(badge.status)}</dd>
                </div>
                {duration ? (
                  <div className="flex gap-2">
                    <dt className="text-(--text-muted)">{t("hookDetailsDuration")}</dt>
                    <dd className="font-mono tabular-nums">{duration}</dd>
                  </div>
                ) : null}
                {badge.matcher ? (
                  <div className="flex min-w-0 gap-2">
                    <dt className="shrink-0 text-(--text-muted)">{t("hookDetailsMatcher")}</dt>
                    <dd className="min-w-0 wrap-anywhere font-mono">{badge.matcher}</dd>
                  </div>
                ) : null}
              </div>
              {badge.reason ? (
                <div className="flex gap-2 text-(--accent-red)">
                  <dt className="shrink-0">{t("hookDetailsReason")}</dt>
                  <dd className="min-w-0 whitespace-pre-wrap wrap-anywhere">{badge.reason}</dd>
                </div>
              ) : null}
            </dl>
            {badge.summary && badge.summary !== badge.reason && badge.summary !== badge.command ? (
              <p className="whitespace-pre-wrap wrap-anywhere">{badge.summary}</p>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function SkillActivityList({ badges = [] }) {
  const visibleBadges = [];
  const seen = new Set();
  for (const badge of Array.isArray(badges) ? badges : []) {
    const key = `${String(badge?.status || "done")}::${String(badge?.name || "").trim()}`;
    if (!String(badge?.name || "").trim() || seen.has(key)) continue;
    seen.add(key);
    visibleBadges.push(badge);
  }
  if (!visibleBadges.length) return null;
  return (
    <div className={cn("my-2 flex flex-col gap-2", PROCESS_META_CLASS)}>
      {visibleBadges.map((badge, index) => (
        <SkillActivityRow
          key={`${badge.name}-${badge.status || "done"}-${index}`}
          badge={badge}
        />
      ))}
    </div>
  );
}

function ProcessGroup({ group }) {
  const [expanded, setExpanded] = useState(false);
  const planCards = [];
  const userInputCards = [];
  const nestedGroups = (group.groups || [])
    .map((item) => {
      if (item?.type !== "tools" || !Array.isArray(item.cards)) return item;
      const kept = [];
      for (const card of item.cards) {
        if (isCreatePlanCard(card)) planCards.push(card);
        else if (isRequestUserInputCard(card)) userInputCards.push(card);
        else kept.push(card);
      }
      return kept.length ? { ...item, cards: kept } : null;
    })
    .filter(Boolean);
  const nestedToolCards = nestedGroups.flatMap((item) =>
    item.type === "tools" ? item.cards || [] : [],
  );
  const toolCount = nestedToolCards.length;
  const thoughtCount = nestedGroups.filter(
    (item) => item.type === "thinking",
  ).length;
  const label =
    thoughtCount === 0 && toolCount > 0
      ? formatToolGroupSummaryLabel(nestedToolCards, t)
      : t("processed");
  const details =
    thoughtCount === 0 && toolCount > 0
      ? ""
      : t("processedDetails")
          .replace("{{thoughts}}", thoughtCount)
          .replace("{{tools}}", toolCount);

  if (!planCards.length && !userInputCards.length && !nestedGroups.length)
    return null;

  return (
    <div className={cn("codemini-disclosure my-2", PROCESS_META_CLASS)}>
      <PlanToolCardGroup cards={planCards} Process={DelegatedWorkProcess} />
      {userInputCards.length > 0 && (
        <div
          className={cn("flex flex-col gap-2", planCards.length > 0 && "mt-4")}
        >
          {userInputCards.map((card) => (
            <ToolCard key={card.id} card={card} />
          ))}
        </div>
      )}
      {nestedGroups.length > 0 && (
        <>
          <DisclosureRowButton
            open={expanded}
            className={cn(
              "codemini-process-trigger",
              (planCards.length > 0 || userInputCards.length > 0) && "mt-4",
            )}
            onClick={() => setExpanded((value) => !value)}
            icon={
              <span className="inline-block size-1.5 rounded-full bg-(--accent-green)" />
            }
          >
            <span>{label}</span>
            {details ? (
              <>
                <span className="codemini-disclosure-sep" aria-hidden="true" />
                <span className="msg-process-meta__detail min-w-0 truncate">
                  {details}
                </span>
              </>
            ) : null}
          </DisclosureRowButton>
          {expanded && (toolCount + thoughtCount > PROCESS_PAGE_SIZE ? (
            <ProcessTimeline groups={nestedGroups} />
          ) : (
            <div className="codemini-disclosure-tree">
              {nestedGroups.map((item, index) => {
                if (item.type === "thinking") {
                  return <ThoughtBlock key={`p-th-${index}`} segment={item} />;
                }
                if (item.type === "tools") {
                  return <ToolGroup key={`p-tg-${index}`} cards={item.cards} />;
                }
                return null;
              })}
            </div>
          ))}
        </>
      )}
    </div>
  );
}

function mergeFileChanges(fileChanges = []) {
  const byPath = new Map();
  const order = [];
  const seen = new Set();
  for (const change of fileChanges) {
    const path = String(change?.path || "");
    if (!path) continue;
    const fingerprint = JSON.stringify({
      path,
      action: change.action || "",
      linesAdded: Number(change.linesAdded || 0),
      linesRemoved: Number(change.linesRemoved || 0),
      changedLine: Number(change.changedLine || 0),
      diffPreview: change.diffPreview || "",
      changeSetId: change.changeSetId || "",
    });
    if (seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    if (!byPath.has(path)) {
      byPath.set(path, {
        ...change,
        linesAdded: 0,
        linesRemoved: 0,
        changes: [],
        changeSetIds: [],
      });
      order.push(path);
    }
    const existing = byPath.get(path);
    existing.linesAdded += Number(change.linesAdded || 0);
    existing.linesRemoved += Number(change.linesRemoved || 0);
    if (!existing.diffPreview && change.diffPreview) {
      existing.diffPreview = change.diffPreview;
      existing.changedLine = change.changedLine;
    }
    existing.changes.push(change);
    if (
      change.changeSetId &&
      !existing.changeSetIds.includes(change.changeSetId)
    ) {
      existing.changeSetIds.push(change.changeSetId);
    }
  }
  return order
    .map((path) => {
      const change = byPath.get(path);
      const lastChange = change.changes[change.changes.length - 1];
      const action = resolveFileChangeSequenceAction(
        change.changes.map((item) => item.action),
      );
      if (!action) return null;
      const trackedChanges = change.changes.filter((item) => item.changeSetId);
      const revertedAt =
        trackedChanges.length > 0 &&
        trackedChanges.every((item) => item.revertedAt)
          ? trackedChanges[trackedChanges.length - 1].revertedAt
          : "";
      return {
        ...change,
        action,
        ...(action === "create"
          ? {
              linesAdded: Math.max(
                0,
                Number(change.linesAdded || 0) -
                  Number(change.linesRemoved || 0),
              ),
              linesRemoved: 0,
              // Keep last preview so expand still has content after create→edit merge.
              diffPreview: String(
                lastChange?.diffPreview || change.diffPreview || "",
              ),
              changes: lastChange?.diffPreview ? [lastChange] : [],
            }
          : {}),
        changeSetId:
          change.changeSetIds.length === 1 ? change.changeSetIds[0] : "",
        revertedAt,
      };
    })
    .filter(Boolean);
}

function getFileChangeSetIds(change) {
  return Array.isArray(change?.changeSetIds) && change.changeSetIds.length
    ? change.changeSetIds
    : change?.changeSetId
      ? [change.changeSetId]
      : [];
}

function getFileChangeUndoKey(change) {
  return getFileChangeSetIds(change).join("|");
}

function formatUndoError(error) {
  const message = error?.message || "";
  if (message.includes("Cannot undo this change cleanly"))
    return t("undoChangeConflict");
  return message || t("undoChangeFailed");
}

function basename(pathText) {
  const value = String(pathText || "").replace(/\\/g, "/");
  return value.split("/").filter(Boolean).pop() || value || "file";
}

function changeHasExpandablePreview(change) {
  if (collectFileChangePatch(change)) return true;
  return getFileChangeSetIds(change).length > 0;
}

function FileChangePreview({ change }) {
  const themeType = usePatchThemeType();
  const currentSessionId = useCurrentSessionId();
  const localPatch = collectFileChangePatch(change);
  const [loadedPatch, setLoadedPatch] = useState("");
  const [loadingPatch, setLoadingPatch] = useState(false);
  const [loadError, setLoadError] = useState("");
  const changeSetIds = getFileChangeSetIds(change);

  useEffect(() => {
    setLoadedPatch("");
    setLoadError("");
    if (localPatch || !changeSetIds.length || !currentSessionId) {
      setLoadingPatch(false);
      return undefined;
    }
    let cancelled = false;
    setLoadingPatch(true);
    (async () => {
      try {
        let patchText = "";
        for (const id of changeSetIds) {
          const result = await api.fetchSessionChangePatch(
            currentSessionId,
            id,
          );
          const next = String(result?.patch || "").trim();
          if (!next) continue;
          patchText = patchText ? `${patchText}\n${next}` : next;
        }
        if (cancelled) return;
        if (!patchText) throw new Error(t("noPreview"));
        setLoadedPatch(patchText);
      } catch (error) {
        if (!cancelled) {
          setLoadError(String(error?.message || t("noPreview")));
        }
      } finally {
        if (!cancelled) setLoadingPatch(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [localPatch, currentSessionId, changeSetIds.join("|")]);

  const patch = localPatch || loadedPatch;
  if (loadingPatch && !patch) {
    return (
      <div className="flex items-center gap-2 px-3 py-3 text-xs text-(--text-muted)">
        <LinearRing size="sm" />
        <span>{t("loading")}</span>
      </div>
    );
  }
  const prepared = prepareFileChangeDiff(patch, {
    path: change?.path,
    action: change?.action,
  });
  if (!prepared.patch) {
    return (
      <div className="px-3 py-3 text-xs text-(--text-muted)">
        {loadError || t("noPreview")}
      </div>
    );
  }

  return (
    <div className="max-h-[420px] overflow-auto bg-(--bg-primary) text-xs">
      <PatchDiff
        className="block min-w-full"
        patch={prepared.patch}
        options={fileChangeDiffOptions(themeType, {
          partial: prepared.partial,
          patchLength: prepared.patch.length,
        })}
      />
    </div>
  );
}

function summarizeFileChanges(changes = []) {
  let totalAdded = 0;
  let totalRemoved = 0;

  for (const change of changes) {
    totalAdded += Number(change?.linesAdded || 0);
    totalRemoved += Number(change?.linesRemoved || 0);
  }

  return {
    fileCount: changes.length,
    totalAdded,
    totalRemoved,
  };
}

function FileChangesOverviewBar({ changes, page, pageCount, onPageChange }) {
  const stats = summarizeFileChanges(changes);
  if (!stats.fileCount) return null;
  const pageButton = "inline-flex size-7 items-center justify-center rounded-md text-(--text-secondary) hover:bg-(--bg-hover) disabled:opacity-35 disabled:cursor-default";

  return (
    <div className="flex flex-wrap items-center min-h-9 gap-x-2 gap-y-1 bg-(--bg-tertiary) px-3 py-1">
      <span className="text-xs font-medium text-(--text-primary)">
        {t("fileChangesOverview").replace("{{count}}", stats.fileCount)}
      </span>
      <span className="flex items-center gap-2 font-mono text-[11px] tabular-nums">
        {stats.totalAdded > 0 && (
          <span className="text-(--accent-green)">+{stats.totalAdded}</span>
        )}
        {stats.totalRemoved > 0 && (
          <span className="text-(--accent-red)">−{stats.totalRemoved}</span>
        )}
      </span>
      {pageCount > 1 && (
        <div className="ml-auto flex items-center gap-1">
          <button type="button" className={pageButton} aria-label={t("fileChangesPrev")} title={t("fileChangesPrev")}
            disabled={page === 1} onClick={() => onPageChange(page - 1)}>
            <CaretLeft size={15} />
          </button>
          <span aria-live="polite" aria-atomic="true" className="whitespace-nowrap text-xs tabular-nums text-(--text-secondary)">
            {page} / {pageCount}
          </span>
          <button type="button" className={pageButton} aria-label={t("fileChangesNext")} title={t("fileChangesNext")}
            disabled={page === pageCount} onClick={() => onPageChange(page + 1)}>
            <CaretRight size={15} />
          </button>
        </div>
      )}
    </div>
  );
}

function FileChangesSummary({ changes }) {
  const currentSessionId = useCurrentSessionId();
  const [openFiles, setOpenFiles] = useState(() => new Set());
  const [requestedPage, setRequestedPage] = useState(1);
  const { page, pageCount, files } = fileChangePage(changes, requestedPage);
  const [undoing, setUndoing] = useState(() => new Set());
  const [revertedUndoKeys, setRevertedUndoKeys] = useState(() => new Set());
  const [undoErrors, setUndoErrors] = useState(() => new Map());
  const [pendingUndo, setPendingUndo] = useState(null);
  const [fileAction, setFileAction] = useState("");
  const [fileActionError, setFileActionError] = useState(null);
  const handleFileAction = async (event, filePath, action) => {
    event.stopPropagation();
    if (!filePath || fileAction) return;
    setFileActionError(null);
    setFileAction(`${filePath}:${action}`);
    try {
      const result = await api.openWorkspaceFile(filePath, action);
      if (result?.error || result?.ok === false) {
        throw new Error(result?.message || t("openFileFailed"));
      }
    } catch (error) {
      setFileActionError({
        path: filePath,
        message: String(error?.message || t("openFileFailed")),
      });
    } finally {
      setFileAction("");
    }
  };
  const confirmUndoChange = async () => {
    if (!pendingUndo || undoing.has(pendingUndo.undoKey)) return;
    const { undoKey, changeSetIds } = pendingUndo;
    setUndoErrors((prev) => {
      const next = new Map(prev);
      next.delete(undoKey);
      return next;
    });
    setUndoing((prev) => new Set(prev).add(undoKey));
    try {
      const result =
        changeSetIds.length > 1
          ? await api.undoSessionChanges(currentSessionId, changeSetIds)
          : await api.undoSessionChange(currentSessionId, changeSetIds[0]);
      if (result?.error || result?.ok === false)
        throw new Error(result.message || t("undoChangeFailed"));
      setRevertedUndoKeys((prev) => new Set(prev).add(undoKey));
      setPendingUndo(null);
    } catch (error) {
      setUndoErrors((prev) =>
        new Map(prev).set(undoKey, formatUndoError(error)),
      );
    } finally {
      setUndoing((prev) => {
        const next = new Set(prev);
        next.delete(undoKey);
        return next;
      });
    }
  };

  if (!changes.length && !pendingUndo) return null;

  return (
    <>
      <div className="codemini-message-surface mt-6 overflow-hidden">
        <FileChangesOverviewBar
          changes={changes}
          page={page}
          pageCount={pageCount}
          onPageChange={setRequestedPage}
        />
        {files.map((c) => {
          const key = c.path;
          const fileOpen = openFiles.has(key);
          const hasPreview = changeHasExpandablePreview(c);
          const changeSetIds = getFileChangeSetIds(c);
          const undoKey = changeSetIds.join("|");
          const isReverted =
            undoKey && (revertedUndoKeys.has(undoKey) || Boolean(c.revertedAt));
          const canOpenFile = Boolean(c.path) && c.action !== "delete";
          const { directory, filename } = splitFileChangePath(c.path);
          const counts = fileChangeCountLabel(c);
          return (
            <div
              key={key}
              className="codemini-disclosure border-t border-(--border-default) first:border-t-0"
            >
              <div
                role={hasPreview ? "button" : undefined}
                tabIndex={hasPreview ? 0 : undefined}
                aria-expanded={hasPreview ? fileOpen : undefined}
                onKeyDown={(event) => {
                  if (!hasPreview || event.target !== event.currentTarget || !["Enter", " "].includes(event.key)) return;
                  event.preventDefault();
                  event.currentTarget.click();
                }}
                onClick={() => {
                  if (!hasPreview) return;
                  setOpenFiles((prev) => {
                    const next = new Set(prev);
                    if (next.has(key)) next.delete(key);
                    else next.add(key);
                    return next;
                  });
                }}
                className={cn(
                  "flex w-full items-center min-h-9 gap-2 border-0 bg-transparent px-3 py-1.5 text-left font-mono text-xs",
                  hasPreview
                    ? "cursor-pointer hover:bg-(--bg-hover)"
                    : "cursor-default",
                )}
              >
                <FileTypeIcon path={c.path} size="sm" />
                <span className="flex min-w-0 flex-1 items-baseline font-mono text-xs">
                  {directory ? (
                    <span className="min-w-0 truncate text-(--text-muted)">
                      {`\u202A${directory}\u202C`}
                    </span>
                  ) : null}
                  <span className={cn("shrink-0 truncate text-(--text-primary)", hasPreview ? "max-w-[calc(100%-18px)]" : "max-w-full")} title={c.path}>
                    {filename}
                  </span>
                  {hasPreview && (
                    <span className="ml-1 shrink-0 self-center text-(--text-muted)">
                      {fileOpen ? <CaretDown size={13} /> : <CaretRight size={13} />}
                    </span>
                  )}
                </span>
                {counts.kind === "created" && (
                  <span className="shrink-0 text-[11px] text-(--accent-green)">
                    {t("fileChangeCreated")}
                  </span>
                )}
                {counts.kind === "deleted" && (
                  <span className="shrink-0 text-[11px] text-(--accent-red)">
                    {t("fileChangeDeleted")}
                  </span>
                )}
                {counts.kind === "counts" && (counts.added > 0 || counts.removed > 0) && (
                  <span className="flex shrink-0 items-center gap-2 font-mono text-[11px] tabular-nums">
                    {counts.added > 0 && (
                      <span className="text-(--accent-green)">+{counts.added}</span>
                    )}
                    {counts.removed > 0 && (
                      <span className="text-(--accent-red)">-{counts.removed}</span>
                    )}
                  </span>
                )}
                {canOpenFile && (
                  <div
                    className="flex h-6 shrink-0 items-center gap-0.5"
                    role="group"
                    aria-label={`${t("openFile")} / ${t("revealFile")}: ${basename(c.path)}`}
                  >
                    <button
                      type="button"
                      className="flex size-6 items-center justify-center rounded-md text-(--text-muted) opacity-80 transition-[background-color,color,opacity,transform] duration-100 hover:bg-(--bg-hover) hover:text-(--accent-blue) hover:opacity-100 active:scale-[0.94] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--accent-blue) disabled:cursor-wait disabled:opacity-40 motion-reduce:transform-none motion-reduce:transition-none"
                      onClick={(event) =>
                        handleFileAction(event, c.path, "open")
                      }
                      aria-label={`${t("openFile")}: ${basename(c.path)}`}
                      title={`${t("openFile")}: ${c.path}`}
                      disabled={Boolean(fileAction)}
                    >
                      {fileAction === `${c.path}:open` ? (
                        <LinearRing size="sm" />
                      ) : (
                        <ArrowSquareOut
                          size={13}
                          weight="bold"
                          aria-hidden="true"
                        />
                      )}
                    </button>
                    <button
                      type="button"
                      className="flex size-6 items-center justify-center rounded-md text-(--text-muted) opacity-80 transition-[background-color,color,opacity,transform] duration-100 hover:bg-(--bg-hover) hover:text-(--accent-blue) hover:opacity-100 active:scale-[0.94] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--accent-blue) disabled:cursor-wait disabled:opacity-40 motion-reduce:transform-none motion-reduce:transition-none"
                      onClick={(event) =>
                        handleFileAction(event, c.path, "reveal")
                      }
                      aria-label={`${t("revealFile")}: ${basename(c.path)}`}
                      title={`${t("revealFile")}: ${c.path}`}
                      disabled={Boolean(fileAction)}
                    >
                      {fileAction === `${c.path}:reveal` ? (
                        <LinearRing size="sm" />
                      ) : (
                        <FolderOpen
                          size={13}
                          weight="bold"
                          aria-hidden="true"
                        />
                      )}
                    </button>
                  </div>
                )}
                {canShowFileChangeUndo(c) && (
                  <span
                    role="button"
                    tabIndex={0}
                    title={
                      isReverted ? t("undoChangeReverted") : t("undoChange")
                    }
                    aria-label={
                      isReverted ? t("undoChangeReverted") : t("undoChange")
                    }
                    onClick={(event) => {
                      event.stopPropagation();
                      if (undoing.has(undoKey) || isReverted) return;
                      setPendingUndo({
                        path: c.path,
                        undoKey,
                        changeSetIds,
                        count: Math.max(1, changeSetIds.length),
                      });
                    }}
                    className={cn(
                      "inline-flex h-6 shrink-0 items-center justify-center rounded-md text-(--text-muted) hover:bg-(--bg-hover) hover:text-(--text-primary)",
                      isReverted
                        ? "pointer-events-none gap-1 px-2 text-[11px] text-(--accent-green)"
                        : "w-6",
                      undoing.has(undoKey) && "pointer-events-none opacity-60",
                    )}
                  >
                    {undoing.has(undoKey) ? (
                      <LinearRing size="sm" />
                    ) : isReverted ? (
                      <>
                        <Check size={13} />
                        <span>{t("undoChangeReverted")}</span>
                      </>
                    ) : (
                      <Undo size={13} />
                    )}
                  </span>
                )}
              </div>
              {undoKey && undoErrors.has(undoKey) && (
                <div className="border-t border-(--border-default) px-3 py-2 text-xs text-(--accent-red)">
                  {undoErrors.get(undoKey)}
                </div>
              )}
              {fileActionError?.path === c.path && (
                <div
                  role="alert"
                  className="border-t border-(--border-default) px-3 py-2 text-xs text-(--accent-red)"
                >
                  {fileActionError.message}
                </div>
              )}
              {fileOpen && (
                <div className="border-t border-(--border-default)">
                  <FileChangePreview change={c} />
                </div>
              )}
            </div>
          );
        })}
      </div>
      <ConfirmDialog
        open={Boolean(pendingUndo)}
        title={t("undoChangeConfirm")}
        description={
          (pendingUndo?.count || 0) > 1
            ? t("undoChangesDescription")
                .replace("{{path}}", pendingUndo?.path || "")
                .replace("{{count}}", pendingUndo?.count || 1)
            : t("undoChangeDescription").replace(
                "{{path}}",
                pendingUndo?.path || "",
              )
        }
        confirmLabel={t("undoChange")}
        loadingLabel={t("undoingChange")}
        loading={Boolean(pendingUndo && undoing.has(pendingUndo.undoKey))}
        onOpenChange={(open) => {
          if (!open) setPendingUndo(null);
        }}
        onConfirm={confirmUndoChange}
      />
    </>
  );
}

function VisualFeedbackScreenshotThumbs({ attachments = [], compact = false }) {
  const images = (Array.isArray(attachments) ? attachments : []).filter(
    (item) => item?.kind === "image" && item.url,
  );
  if (!images.length) return null;
  return (
    <div className={cn("mt-2 flex flex-wrap gap-2", compact && "gap-1.5")}>
      {images.map((item) => (
        <img
          key={item.id || item.url}
          src={item.url}
          alt={item.name || t("attachmentImage")}
          className={cn(
            "rounded-lg object-contain bg-(--bg-primary)/40",
            compact ? "h-14 max-w-24" : "max-h-40 max-w-full",
          )}
        />
      ))}
    </div>
  );
}

function VisualFeedbackUserContent({ summaryText, modelText, attachments = [] }) {
  const [open, setOpen] = useState(false);
  const payload = String(modelText || "").trim();
  const canExpand = Boolean(payload);
  return (
    <div className="flex w-full min-w-0 flex-col items-stretch">
      {summaryText ? <UserText text={summaryText} /> : null}
      {!open ? <VisualFeedbackScreenshotThumbs attachments={attachments} compact /> : null}
      {canExpand ? (
        <>
          <button
            type="button"
            className="mt-2 inline-flex items-center gap-1 self-start rounded-md text-[11px] font-medium text-(--text-muted) hover:text-(--text-secondary)"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
          >
            {open ? <CaretDown size={12} /> : <CaretRight size={12} />}
            {open ? t("visualFeedbackBubbleCollapse") : t("visualFeedbackBubbleExpand")}
          </button>
          {open ? (
            <>
              <VisualFeedbackScreenshotThumbs attachments={attachments} />
              <pre className="mt-2 max-h-[min(320px,50vh)] overflow-auto whitespace-pre-wrap break-words rounded-xl bg-(--bg-primary)/35 px-3 py-2 text-left text-[12px] leading-5 text-(--text-secondary)">
                {payload}
              </pre>
            </>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function UserText({ text }) {
  const match = String(text || "").match(/^(\/([A-Za-z0-9_-]+))(\s+[\s\S]*)?$/);
  if (!match) {
    return (
      <StreamdownRenderer text={text} streaming={false} inlineEmbeds={false} />
    );
  }

  const [, token, skillName, rest = ""] = match;
  if (skillName === "dream") {
    return (
      <div className="msg-body whitespace-pre-wrap text-(--text-primary)">
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="inline-flex items-center gap-1 rounded-md bg-(--accent-cyan-bg) px-1.5 py-0.5 text-(--accent-cyan) font-mono text-[0.92em] cursor-help align-baseline">
              <Moon size={13} />
              {token}
            </span>
          </TooltipTrigger>
          <TooltipContent
            side="top"
            sideOffset={8}
            className="max-w-75 px-4 py-3 leading-relaxed whitespace-normal"
          >
            <div className="font-semibold mb-1.5">Dream</div>
            <div className="text-(--text-secondary)">
              Runs the memory worker's Dream stages now: reconcile duplicates and
              conflicts, and promote or demote facts.
            </div>
          </TooltipContent>
        </Tooltip>
        {rest}
      </div>
    );
  }

  return (
    <StreamdownRenderer text={text} streaming={false} inlineEmbeds={false} />
  );
}

function UserSkillChips({ badges = [], className }) {
  const items = userSkillChipBadges(badges);
  if (!items.length) return null;
  return (
    <div className={cn("flex max-w-full flex-wrap gap-1.5", className)}>
      {items.map(({ name, status }) => {
        const always = status === "always";
        return (
          <span
            key={name}
            className={cn(
              "codemini-status-chip inline-flex max-w-full items-center gap-1.5 px-2 py-1 text-[12px]",
              always
                ? "border-(--border-default) bg-(--bg-secondary) text-(--text-secondary)"
                : "border-(--accent-purple)/25 bg-(--accent-purple-bg) text-accent-purple",
            )}
          >
            <Hammer
              size={14}
              className={cn("shrink-0", always && "opacity-70")}
            />
            <span className="max-w-[220px] truncate">{name}</span>
          </span>
        );
      })}
    </div>
  );
}

function ScrapbookUserAttachment({ item }) {
  const actions = useAppActions();
  const entryId = parseScrapbookEntryId(item);
  const label = item.name || t("scrapbookUntitled");
  const canOpen = Boolean(entryId);

  if (!canOpen) {
    return (
      <span className="codemini-status-chip inline-flex max-w-full items-center gap-1.5 border-(--border-default) bg-(--bg-secondary) px-2 py-1 text-[12px] text-(--text-secondary)">
        <Notebook size={14} className="shrink-0" />
        <span className="max-w-55 truncate">{label}</span>
      </span>
    );
  }

  return (
    <button
      type="button"
      onClick={() => actions.openScrapbookEntry(entryId)}
      title={t("scrapbookOpenEntry")}
      aria-label={`${t("scrapbookOpenEntry")}: ${label}`}
      className="codemini-status-chip inline-flex max-w-full items-center gap-1.5 border-(--border-default) bg-(--bg-secondary) px-2 py-1 text-[12px] text-(--text-secondary) transition-colors hover:border-(--border-strong) hover:bg-(--bg-hover) hover:text-(--text-primary)"
    >
      <Notebook size={14} className="shrink-0" />
      <span className="max-w-55 truncate">{label}</span>
      <ArrowSquareOut size={12} className="shrink-0 opacity-70" />
    </button>
  );
}

function UserFileReferenceChips({ references = [], className }) {
  const items = Array.isArray(references) ? references : [];
  if (!items.length) return null;

  return (
    <div className={cn("flex max-w-full flex-wrap gap-1.5", className)}>
      {items.map((item) => {
        const pathText = String(item?.path || "").trim();
        if (!pathText) return null;
        const normalizedPath = pathText.replace(/\\/g, "/");
        const fallbackName = basename(normalizedPath);
        const fallbackDir = normalizedPath.includes("/")
          ? normalizedPath.slice(0, normalizedPath.lastIndexOf("/"))
          : "";
        const name = String(item?.name || fallbackName).trim() || fallbackName;
        const dir = String(item?.dir || fallbackDir).trim();
        return (
          <span
            key={pathText}
            className="codemini-status-chip inline-flex max-w-full items-center gap-1.5 px-2 py-1 text-[12px] text-(--text-secondary)"
            title={`@${pathText}`}
          >
            <FileTypeIcon path={pathText} size="sm" />
            <span className="max-w-[220px] truncate font-mono text-(--text-primary)">
              {name}
            </span>
            {dir ? (
              <span className="max-w-[220px] truncate font-mono text-[11px] text-(--text-muted)">
                ({dir})
              </span>
            ) : null}
          </span>
        );
      })}
    </div>
  );
}

function UserAttachments({ attachments = [], className }) {
  const items = Array.isArray(attachments) ? attachments : [];
  if (!items.length) return null;

  return (
    <AttachmentGroup className={cn("max-w-full", className)}>
      {items.map((item) => {
        if (item?.kind === "image" && item.url) {
          return <UserImageAttachment key={item.id || item.url} item={item} />;
        }
        if (
          item?.kind === "scrapbook" ||
          String(item?.id || "").startsWith("scrapbook:")
        ) {
          return (
            <ScrapbookUserAttachment key={item.id || item.name} item={item} />
          );
        }
        return (
          <Attachment key={item.id || item.name} size="sm">
            <AttachmentMedia>
              <FileText />
            </AttachmentMedia>
            <AttachmentContent>
              <AttachmentTitle>{item.name}</AttachmentTitle>
              <AttachmentDescription>
                {compactBytes(item.size)}
              </AttachmentDescription>
            </AttachmentContent>
          </Attachment>
        );
      })}
    </AttachmentGroup>
  );
}

function UserImageAttachment({ item }) {
  const [open, setOpen] = useState(false);
  const label = item.name || t("attachmentImage");

  return (
    <>
      <Attachment
        orientation="vertical"
        className="w-40 border-0 bg-transparent p-0 shadow-none focus-within:ring-0"
      >
        <AttachmentMedia
          variant="image"
          className="aspect-[4/3] w-full rounded-xl p-0"
        >
          <img
            src={item.url}
            alt={label}
            loading="lazy"
            decoding="async"
            className="size-full object-cover"
          />
        </AttachmentMedia>
        <AttachmentTrigger aria-label={label} onClick={() => setOpen(true)} />
      </Attachment>
      {open && (
        <ImagePreviewDialog
          src={item.url}
          alt={label}
          caption={label}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function parseSpecExecutionText(text = "") {
  const value = String(text || "").trim();
  const match = value.match(
    /^(Execute approved spec|执行已批准的 spec|Plan execute approved spec|计划执行已批准的 spec):\s*(.+?)(?:\r?\n|$)/,
  );
  if (!match) return null;
  const pathMatch = value.match(/(?:^|\r?\n)(?:Spec path|Spec 路径):\s*(.+)$/);
  return {
    title: match[2].trim() || "spec",
    filePath: pathMatch?.[1]?.trim() || "",
    mode:
      match[1] === "Plan execute approved spec" ||
      match[1] === "计划执行已批准的 spec"
        ? "plan"
        : "direct",
  };
}

function SpecExecutionCard({ details = {} }) {
  const title = String(details.title || "spec").trim();
  const filePath = String(details.filePath || "").trim();
  const mode = details.mode === "plan" ? "plan" : "direct";
  const modeLabel = mode === "plan" ? t("specPlanMode") : t("specDirectMode");
  return (
    <div className="codemini-linear-card w-full max-w-2xl rounded-lg p-3 text-left">
      <div className="flex items-start gap-3">
        {/* <span className="codemini-linear-icon mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md">
          <FileText size={16} weight="regular" />
        </span> */}
        <div className="min-w-0 flex-1 flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge
              variant="outline"
              className={cn(
                ROLE_BADGE_CLASS,
                "border-(--border-default) bg-(--bg-primary) text-(--text-secondary)",
              )}
            >
              SPEC
            </Badge>
            <Badge
              variant="outline"
              className="codemini-linear-pill h-5 rounded-md px-1.5 py-0 text-[10px] font-medium uppercase tracking-[0.04em] shadow-none"
            >
              <span className="inline-flex items-center gap-1">
                <Play size={9} weight="fill" />
                {modeLabel}
              </span>
            </Badge>
          </div>
          <div className="truncate text-[13px] font-medium leading-5 text-(--text-primary)">
            {title}
          </div>
          {filePath ? (
            <div
              className="truncate font-mono text-[10px] leading-5 text-(--text-muted)"
              title={filePath}
            >
              {filePath}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function getMessageText(message) {
  const text = String(message?.text || "");
  if (text) return text;
  return (message?.segments || [])
    .filter((segment) => segment.type === "text" || segment.type === "handoff")
    .map((segment) => String(segment.text || ""))
    .join("");
}

async function writeClipboard(text) {
  const value = String(text || "");
  if (!value) return false;
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return true;
  }
  const textarea = document.createElement("textarea");
  textarea.value = value;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.left = "-9999px";
  textarea.style.top = "0";
  document.body.appendChild(textarea);
  textarea.select();
  const ok = document.execCommand("copy");
  document.body.removeChild(textarea);
  return ok;
}

function MessageActionButton({
  label,
  copiedLabel,
  copied = false,
  disabled = false,
  onClick,
  children,
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={copied ? copiedLabel || label : label}
          disabled={disabled}
          onClick={onClick}
          className="inline-flex size-8 items-center justify-center rounded-md border-0 bg-transparent text-(--text-muted) transition-colors hover:bg-(--bg-hover) hover:text-(--text-primary) disabled:cursor-not-allowed disabled:opacity-45"
        >
          {copied ? <Check size={17} /> : children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {copied ? copiedLabel || label : label}
      </TooltipContent>
    </Tooltip>
  );
}

function RetrievedMemoryButton({ memories = [] }) {
  if (!memories.length) return null;
  const countLabel = t("memoryRetrievedCount").replace("{n}", memories.length);

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={countLabel}
          className="inline-flex size-8 items-center justify-center rounded-md border-0 bg-transparent text-(--text-muted) transition-colors hover:bg-(--bg-hover) hover:text-(--text-primary) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-strong)"
        >
          <Brain size={17} />
        </button>
      </TooltipTrigger>
      <TooltipContent
        side="bottom"
        align="start"
        sideOffset={6}
        className="w-80 max-w-[calc(100vw-2rem)] p-0 text-left text-pretty"
      >
        <div className="border-b border-(--border-default) px-3 py-2 text-[11px] font-semibold text-(--text-secondary)">
          {countLabel}
        </div>
        <div className="grid max-h-72 gap-0.5 overflow-y-auto p-1.5">
          {memories.map((memory, index) => {
            const score = Number(memory?.score);
            const meta = [
              memory?.scope,
              memory?.kind,
              memory?.family,
              Number.isFinite(score) ? score.toFixed(3) : "",
            ].filter(Boolean);
            return (
              <div key={memory?.id || index} className="rounded-md px-2 py-1.5">
                <div className="text-[12px] leading-5 text-(--text-primary)">
                  {memory?.summary || memory?.content || memory?.id}
                </div>
                {meta.length ? (
                  <div className="mt-0.5 font-mono text-[10px] leading-4 text-(--text-muted)">
                    {meta.join(" · ")}
                  </div>
                ) : null}
                {memory?.recallReason ? (
                  <div className="mt-0.5 text-[10px] leading-4 text-(--text-muted)">
                    {memory.recallReason}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

function isMessageComplete(message, renderGroups = []) {
  if (message?.loading) return false;
  if (message?.isComplete === false) return false;
  if (
    message?.planStep &&
    !["done", "failed"].includes(String(message.planStep.status || ""))
  ) {
    return false;
  }
  const groups = Array.isArray(renderGroups) ? renderGroups : [];
  const hasStreamingSegment = (segment) => {
    if (!segment || typeof segment !== "object") return false;
    if (segment.isStreaming) return true;
    if (segment.type === "tools") {
      return (segment.cards || []).some((card) => card.status === "running");
    }
    if (segment.type === "process") {
      return (segment.groups || []).some(hasStreamingSegment);
    }
    return false;
  };
  return !groups.some(hasStreamingSegment);
}

function shouldShowMessageActions(message, messageComplete) {
  if (!messageComplete) return false;
  const planStep = message?.planStep;
  if (!planStep) return true;
  return (
    String(planStep.role || "").toLowerCase() === "summarizer" &&
    Number(planStep.step) === Number(planStep.total)
  );
}

/**
 * Post-completion extras (related links, file diffs) follow this message only.
 * Do not gate on session-wide live/streaming — that hides finished bubbles' links
 * for the whole next turn and remounts them when streaming ends.
 */
export function shouldShowPostCompletionExtras(
  message,
  messageComplete,
  hasContent,
) {
  if (!messageComplete || !hasContent) return false;
  const planStep = message?.planStep;
  if (!planStep) return true;
  return String(planStep.role || "").toLowerCase() === "summarizer";
}

function shouldShowFileChanges(
  message,
  messageComplete,
  mergedFileChanges,
  { crewActive = false } = {},
) {
  if (
    !shouldShowCrewModeFileChanges(message, { crewActive }) ||
    mergedFileChanges.length === 0
  ) {
    return false;
  }
  return shouldShowPostCompletionExtras(
    message,
    messageComplete,
    mergedFileChanges.length > 0,
  );
}

function MessageActions({
  text,
  usage = null,
  sdkProvider = "",
  model = "",
  showUsage = true,
  retryPrompt = "",
  canRetry = false,
  canSaveToScrapbook = false,
  retrievedMemories = [],
  showFork = false,
  canFork = false,
  messageId = "",
  onSaveToScrapbook,
  onRetry,
  align = "left",
  sources,
  hideActions = false,
  className,
}) {
  const actions = useAppActions();
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [forking, setForking] = useState(false);
  const [forkTitle, setForkTitle] = useState(null);
  const [forkError, setForkError] = useState("");
  const [saveDialogOpen, setSaveDialogOpen] = useState(false);
  const [saveError, setSaveError] = useState("");
  const dialogTriggerRef = useRef(null);
  const forkInputRef = useRef(null);
  const descriptionId = useId();

  function restoreActionFocus(event) {
    event.preventDefault();
    dialogTriggerRef.current?.focus();
  }

  function openForkDialog(event) {
    dialogTriggerRef.current = event.currentTarget;
    const sourceTitle = actions.getCurrentSessionTitle().trim();
    const { emoji } = splitEmojiTitle(sourceTitle);
    setForkError("");
    setForkTitle(`${emoji ? "" : "🌿 "}${sourceTitle || t("newChat")} (1)`);
  }

  async function handleFork(event) {
    event.preventDefault();
    const title = forkTitle?.trim();
    if (!canFork || forking || !messageId || !title) return;
    setForkError("");
    setForking(true);
    try {
      const result = await actions.forkSession(messageId, title);
      if (result.ok) setForkTitle(null);
      else setForkError(result.message);
    } finally {
      setForking(false);
    }
  }

  async function handleCopy() {
    const ok = await writeClipboard(text);
    if (!ok) return;
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  }

  async function handleSaveToScrapbook(navigateAfterSave = false) {
    if (!canSaveToScrapbook || saving) return;
    setSaveError("");
    setSaving(true);
    try {
      const result = await onSaveToScrapbook?.();
      const entryId = result?.entry?.id;
      if (result?.error || !entryId) {
        setSaveError(result?.message || t("scrapbookSaveFailed"));
        return;
      }
      setSaveDialogOpen(false);
      if (navigateAfterSave) {
        actions.openScrapbookEntry(entryId);
      } else {
        setSaved(true);
        window.setTimeout(() => setSaved(false), 1400);
      }
    } finally {
      setSaving(false);
    }
  }

  const actionButtons = (
    <>
      <MessageActionButton
        label={t("copyMessage")}
        copiedLabel={t("copied")}
        copied={copied}
        disabled={!text}
        onClick={handleCopy}
      >
        {align === "right" ? <Copy size={17} /> : <ReplyCopyIcon />}
      </MessageActionButton>
      {showFork && (
        <MessageActionButton
          label={canFork ? t("forkSession") : t("forkSessionBusy")}
          disabled={!canFork || forking || !messageId}
          onClick={openForkDialog}
        >
          <GitBranch size={17} />
        </MessageActionButton>
      )}
      {canSaveToScrapbook && (
        <MessageActionButton
          label={saving ? t("scrapbookSavingAnswer") : t("scrapbookSaveAnswer")}
          copiedLabel={t("scrapbookSavedAnswer")}
          copied={saved}
          disabled={!text || saving}
          onClick={(event) => {
            dialogTriggerRef.current = event.currentTarget;
            setSaveError("");
            setSaveDialogOpen(true);
          }}
        >
          <Notebook size={17} />
        </MessageActionButton>
      )}
      <RetrievedMemoryButton memories={retrievedMemories} />
      {canRetry && (
        <MessageActionButton
          label={t("retry")}
          disabled={!messageId}
          onClick={() => onRetry?.(messageId)}
        >
          {align === "right" ? <ArrowCounterClockwise size={17} /> : <ReplyRetryIcon />}
        </MessageActionButton>
      )}
    </>
  );

  return (
    <EmbedBanner
      items={sources}
      className={className}
      renderActions={(sourceToggle) => (
        <div className="flex min-h-8 w-full flex-wrap items-center gap-1">
          {align !== "right" && !hideActions && (
            <div className="flex shrink-0 items-center gap-1">{actionButtons}</div>
          )}
          {sourceToggle}
          {showUsage && (
            <div className={cn("flex min-w-0 max-w-full items-center justify-end gap-1", align !== "right" && "ml-auto")}>
              <UsageBadge usage={usage} sdkProvider={sdkProvider} model={model} compact />
            </div>
          )}
          {align === "right" && (
            <div className="ml-auto flex shrink-0 items-center gap-1">{actionButtons}</div>
          )}
        </div>
      )}
    >
      <Dialog
        open={saveDialogOpen}
        onOpenChange={(open) => !saving && setSaveDialogOpen(open)}
      >
        <DialogContent
          className="w-[calc(100vw-1.5rem)] max-w-[420px] gap-4 sm:max-w-[420px]"
          data-compact="true"
          aria-describedby={`${descriptionId}-save`}
          onCloseAutoFocus={restoreActionFocus}
        >
          <DialogHeader showCloseButton={!saving}>
            <DialogTitle>{t("scrapbookSaveAnswer")}</DialogTitle>
            <DialogDescription id={`${descriptionId}-save`}>
              {t("scrapbookSaveAnswerDescription")}
            </DialogDescription>
          </DialogHeader>
          {saveError ? <p role="alert" className="text-xs text-(--accent-red)">{saveError}</p> : null}
          <DialogFooter className="flex-row flex-wrap justify-end">
            <Button
              type="button"
              variant="ghost"
              disabled={saving}
              onClick={() => setSaveDialogOpen(false)}
            >
              {t("cancel")}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={() => handleSaveToScrapbook(false)}
            >
              {t("scrapbookSaveAndStay")}
            </Button>
            <Button
              type="button"
              variant="default"
              disabled={saving}
              onClick={() => handleSaveToScrapbook(true)}
            >
              {saving ? t("scrapbookSavingAnswer") : t("scrapbookSaveAndOpen")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={forkTitle !== null}
        onOpenChange={(open) => !open && !forking && setForkTitle(null)}
      >
        <DialogContent
          className="sm:max-w-[420px]"
          data-compact="true"
          aria-describedby={`${descriptionId}-fork`}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            forkInputRef.current?.focus();
            forkInputRef.current?.select();
          }}
          onCloseAutoFocus={restoreActionFocus}
        >
          <DialogHeader showCloseButton={!forking}>
            <DialogTitle>{t("forkSessionTitle")}</DialogTitle>
            <DialogDescription id={`${descriptionId}-fork`}>{t("forkSessionDescription")}</DialogDescription>
          </DialogHeader>
          <form className="grid min-w-0 gap-4 pt-3" onSubmit={handleFork}>
            <label className="grid gap-1.5 text-xs font-medium text-(--text-secondary)">
              {t("forkTitleLabel")}
              <Input
                ref={forkInputRef}
                value={forkTitle ?? ""}
                onChange={(event) => setForkTitle(event.target.value)}
                required
                disabled={forking}
              />
            </label>
            {forkError || !canFork ? (
              <p role="alert" className="text-xs text-(--accent-red)">{canFork ? forkError : t("forkSessionBusy")}</p>
            ) : null}
            <DialogFooter className="flex-row justify-end">
              <Button type="button" variant="ghost" disabled={forking} onClick={() => setForkTitle(null)}>
                {t("cancel")}
              </Button>
              <Button type="submit" disabled={forking || !canFork || !forkTitle?.trim()}>
                {t(forking ? "forkSessionCreating" : "forkSessionConfirm")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </EmbedBanner>
  );
}

function renderGroupItem(group, i, pin = null) {
  if (group.type === "text") {
    return (
      <div key={`t-${i}-${group.isStreaming ? "s" : "d"}`} className="message-text-row my-2">
        <StreamdownRenderer
          text={group.text}
          streaming={group.isStreaming}
          className="codemini-assistant-markdown"
          inlineEmbeds={false}
          sourceChips
        />
      </div>
    );
  }
  if (group.type === "tools") {
    const planId = (group.cards || []).find((card) =>
      isCreatePlanCard(card),
    )?.id;
    const firstId = group.cards?.[0]?.id;
    return (
              <ToolGroup key={planId || firstId || `tg-${i}`} cards={group.cards} />
    );
  }
  if (group.type === "thinking") {
    return (
      <ThoughtBlock
        key={`th-${i}`}
        segment={group}
        pinnedOpen={isPinnedThinking(group, pin)}
      />
    );
  }
  if (group.type === "handoff") {
    return <HandoffBlock key={`ho-${i}`} segment={group} />;
  }
  if (group.type === "skill") {
    return (
      <SkillActivityRow
        key={`sk-${i}-${group.name || "skill"}`}
        badge={group}
        className={cn("my-2", PROCESS_META_CLASS)}
      />
    );
  }
  if (group.type === "process") {
    return <ProcessGroup key={`pg-${i}`} group={group} />;
  }
  return null;
}

function fillProcessText(key, values) {
  return Object.entries(values).reduce(
    (text, [name, value]) => text.replaceAll(`{{${name}}}`, String(value)),
    t(key),
  );
}

function ProcessTimeline({ groups, pin }) {
  const [selection, setSelection] = useState(null);
  const rows = useMemo(() => processRows(groups), [groups]);
  if (selection && rows.length < selection.total) setSelection(null);
  const pages = timelinePages(rows.length, selection);
  const { start, end, added } = pages;
  const numbers = visibleProcessPageNumbers(pages.page, pages.pageCount);
  const onFirst = pages.page === 1;
  const onLast = pages.page === pages.pageCount && !added;
  return (
    <div className="codemini-disclosure-tree process-timeline">
      {rows.slice(start, end).map((group, i) => renderGroupItem(group, start + i, pin))}
      {rows.length > PROCESS_PAGE_SIZE && (
        <nav className="process-pages" aria-label={t("processed")}>
          <button type="button" disabled={onFirst}
            aria-label={t("processFirst")} title={t("processFirst")}
            onClick={() => setSelection(pages.select(1))}>
            <SkipBack size={14} aria-hidden="true" />
          </button>
          {numbers.map((number, index) => number == null ? (
            <span key={`gap-${index}`} className="process-pages-gap" aria-hidden="true">…</span>
          ) : (
            <button key={number} type="button"
              aria-current={number === pages.page ? "page" : undefined}
              aria-label={fillProcessText("processPage", { page: number })}
              onClick={() => setSelection(pages.select(number))}>
              {number}
            </button>
          ))}
          <button type="button" disabled={onLast}
            aria-label={t("processLatest")}
            title={t("processLatest")} onClick={() => setSelection(null)}>
            <SkipForward size={14} aria-hidden="true" />
          </button>
          <span className="process-pages-count" aria-live="polite">
            {fillProcessText("processCount", { start: start + 1, end, total: rows.length })}
          </span>
        </nav>
      )}
    </div>
  );
}

// Keep prose and interactive cards in place while a reply is streaming.
function renderLiveGroups(groups, pin) {
  const isInteractive = card => isTodoCard(card) || isCreatePlanCard(card)
    || isRequestUserInputCard(card) || isHtmlArtifactCard(card);
  const parts = splitProcessToolGroups(groups, isInteractive);
  const items = [];
  let pending = [];
  let count = 0;
  function flush(index) {
    const first = index - pending.length;
    if (count > PROCESS_PAGE_SIZE) {
      items.push(<ProcessTimeline key={`live-${first}`} groups={pending} pin={pin} />);
    } else {
      pending.forEach((group, i) => items.push(renderGroupItem(group, first + i, pin)));
    }
    pending = [];
    count = 0;
  }
  parts.forEach((group, i) => {
    if (group.type === "thinking" || (group.type === "tools" && group.cards.every(card => !isInteractive(card)))) {
      pending.push(group);
      count += group.type === "tools" ? group.cards.length : 1;
    } else {
      flush(i);
      items.push(renderGroupItem(group, i, pin));
    }
  });
  flush(parts.length);
  return items;
}

function AnswerProcessFold({ groups, durationMs }) {
  const [expanded, setExpanded] = useState(false);
  const duration = formatProcessDuration(durationMs);
  const label = duration
    ? t("processedFor").replace("{{duration}}", duration)
    : t("processed");

  return (
    <div
      className={cn(
        "codemini-answer-fold codemini-disclosure my-2",
        PROCESS_META_CLASS,
      )}
    >
      <DisclosureRowButton
        className="codemini-process-trigger"
        open={expanded}
        onClick={() => setExpanded((value) => !value)}
        icon={
          <span className="inline-block size-1.5 rounded-full bg-(--accent-blue)" />
        }
      >
        <span>{label}</span>
      </DisclosureRowButton>
      {expanded && <ProcessTimeline groups={groups} />}
    </div>
  );
}

function DelegatedWorkProcess({ segments, running }) {
  const groups = useMemo(() => buildRenderGroups(segments), [segments]);
  if (!groups.length) return null;
  if (!running) return <AnswerProcessFold groups={groups} />;
  return renderLiveGroups(groups, findLatestPinnedProcess(groups));
}

export const MessageBubble = memo(function MessageBubble({
  message,
  retrievedMemories = [],
  onRetry,
  dockTodo = false,
  dockGoal = false,
  turnActive = false,
  retryAllowed = false,
}) {
  const crewActive = useCrewActive();
  const suppressCrewTodos = shouldSuppressCrewTaskTodos({ crewActive });
  const actions = useAppActions();
  const {
    role,
    segments,
    skillBadges,
    fileChanges,
    startupTodos,
    text: legacyText,
    timestamp,
    planStep,
    usage,
    sdkProvider,
    model,
    attachments = [],
    fileReferences = [],
  } = message;
  const ts = timestamp ? formatTimestamp(timestamp) : "";

  const renderGroups = useMemo(() => {
    // A stopped or restored turn can still contain streaming flags. Settle them
    // so the reply stops animating and any buffered thinking remains readable.
    const groups = buildRenderGroups(segments || []).map((group) =>
      (group.type === "text" || group.type === "thinking") && group.isStreaming && !turnActive
        ? { ...group, isStreaming: false }
        : group,
    );
    const hasStreamingText = groups.some(
      (group) => group.type === "text" && group.isStreaming,
    );
    const messageInProgress =
      Boolean(message?.loading) ||
      message?.isComplete === false ||
      (message?.planStep &&
        !["done", "failed"].includes(String(message.planStep.status || "")));
    return collapseProcessGroups(groups, {
      disabled: hasStreamingText || messageInProgress,
    });
  }, [
    message?.isComplete,
    message?.loading,
    message?.planStep,
    segments,
    turnActive,
  ]);

  const messageComplete =
    role === "you" || isMessageComplete(message, renderGroups);
  const [messageEmbeds, setMessageEmbeds] = useState([]);
  useEffect(() => {
    if (role === "you" || !messageComplete) {
      setMessageEmbeds((prev) => (prev.length === 0 ? prev : []));
      return undefined;
    }
    startTransition(() => {
      setMessageEmbeds(collectMessageEmbeds(segments || []));
    });
  }, [messageComplete, role, segments]);

  const answerLayout = useMemo(
    () =>
      layoutAnswerProcessWithPlans(
        renderGroups,
        message?.timestamp || message?.createdAt,
        { fold: messageComplete, omitTodo: dockTodo || suppressCrewTodos },
      ),
    [
      dockTodo,
      message?.createdAt,
      message?.timestamp,
      messageComplete,
      renderGroups,
    ],
  );
  const hasAnswerFold = answerLayout.hasFold;
  const preAnswerDuration = answerLayout.durationMs;
  const usesAnswerLayout = answerLayout.hasTodo || hasAnswerFold;
  const pinnedProcess = useMemo(() => {
    const groups = usesAnswerLayout
      ? answerLayout.items.flatMap((item) =>
          item.type === "group" ? [item.group] : [],
        )
      : renderGroups;
    return findLatestPinnedProcess(groups);
  }, [answerLayout, renderGroups, usesAnswerLayout]);
  const mergedFileChanges = useMemo(
    () => mergeFileChanges(fileChanges || []),
    [fileChanges],
  );

  const rawMessageText = getMessageText(message) || legacyText || "";
  const rawResponseStatus = String(
    message.responseStatus || message.response_status || "",
  ).toLowerCase();
  const isStandaloneManualAbortDivider =
    role === "divider" &&
    (message.dividerType === "manual-abort" ||
      message.dividerType === "abort" ||
      rawResponseStatus === "aborted");
  const renderDivider = (label) => (
    <div data-message-id={message.id} className="py-3 px-6 text-center">
      <div className="max-w-[860px] mx-auto relative">
        <div className="border-t border-border" />
        <span className="text-xs text-(--text-muted) bg-(--bg-primary) px-2 absolute -top-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap">
          {label}
        </span>
      </div>
    </div>
  );
  const renderCrewWakeDivider = (label) => (
    <div data-message-id={message.id} className="px-6 py-3">
      <div className="mx-auto flex max-w-[860px] items-center gap-3">
        <div className="h-px min-w-6 flex-1 bg-border" />
        <span className="min-w-0 max-w-[min(100%,36rem)] whitespace-normal break-words text-center text-xs leading-5 text-(--text-muted)">
          {label}
        </span>
        <div className="h-px min-w-6 flex-1 bg-border" />
      </div>
    </div>
  );

  if (isStandaloneManualAbortDivider) {
    return null;
  }

  if (role === "divider") {
    if (message.dividerType === "crew-wake") {
      return renderCrewWakeDivider(
        rawMessageText || legacyText || t("crewWakeDivider"),
      );
    }
    if (message.dividerType === "compact") {
      const savedUsage = rawMessageText.match(/(\d+)%\s*→\s*(\d+)%/);
      const before = Number(message.beforePct ?? savedUsage?.[1]);
      const after = Number(message.afterPct ?? savedUsage?.[2]);
      if (Number.isFinite(before) && Number.isFinite(after)) {
        return renderDivider(t("compactDividerUsage")
          .replace("{before}", String(Math.round(before)))
          .replace("{after}", String(Math.round(after))));
      }
      return renderDivider(rawMessageText || t("compactDivider"));
    }
    return renderDivider(legacyText || t("compactDivider"));
  }

  if (role === "system") {
    const dreamNotice = getDreamNotice(legacyText);
    if (dreamNotice) return null;

    if (
      String(legacyText || "").startsWith("Reflect skill") ||
      String(legacyText || "").startsWith(
        "Reflect found no reusable skill candidate.",
      )
    ) {
      return null;
    }

    const isWaitingReview =
      legacyText?.includes("等待计划审阅") ||
      legacyText?.includes("Waiting for plan review");
    if (isWaitingReview) {
      return null;
    }

    if (message.transientKey === "waiting-response") {
      return (
        <div data-message-id={message.id} className="py-2 group/message">
          <ResponseLoader
            className="min-h-5"
            label={legacyText || t("waitingResponse")}
          />
        </div>
      );
    }

    return (
      <div
        data-message-id={message.id}
        className="py-2 px-6 text-xs text-(--text-muted) text-center"
      >
        <div className="max-w-[860px] mx-auto px-3 py-1">
          {legacyText}
          {startupTodos && <TodoList todos={startupTodos} />}
        </div>
      </div>
    );
  }

  if (role === "plan-overview") {
    const { planOverview } = message;
    const overview = planOverview || {};
    const steps = Array.isArray(overview.steps) ? overview.steps : [];

    return (
      <div data-message-id={message.id} className="py-2 my-2">
        <div className="flex items-center gap-2 mb-1.5">
          <span
            className={cn(
              "codemini-status-chip inline-flex h-5 items-center px-1.5 py-0 text-[10px] font-medium uppercase tracking-[0.04em]",
              ROLE_STYLES["plan-overview"].badge,
            )}
          >
            {t("planTitle")}
          </span>
          {ts && <span className="text-[11px] text-(--text-muted)">{ts}</span>}
        </div>
        <div className="codemini-linear-card max-w-3xl flex flex-col gap-2.5 rounded-lg p-3">
          {overview.goal && (
            <p className="text-[13px] text-(--text-primary) leading-relaxed font-medium">
              {overview.goal}
            </p>
          )}
          <div className="flex flex-col gap-1.5">
            {steps.map((step, i) => (
              <div key={i} className="flex items-center gap-2 text-[13px]">
                <span
                  className={cn(
                    "flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[11px] font-medium",
                    "codemini-linear-step",
                    step.status === "done" && "codemini-linear-step--done",
                    step.status === "failed" && "codemini-linear-step--failed",
                    step.status === "running" &&
                      "codemini-linear-step--running",
                  )}
                >
                  <PlanStepStatusGlyph step={step} index={i} />
                </span>
                <Badge
                  variant="outline"
                  className={cn(
                    ROLE_BADGE_CLASS,
                    ROLE_PILLS[step.role] ||
                      "border-(--border-default) bg-(--bg-primary) text-(--text-muted)",
                  )}
                >
                  {String(step.role || "step").toUpperCase()}
                </Badge>
                <span className="truncate text-(--text-secondary)">
                  {step.title}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  const youText =
    role === "you"
      ? legacyText ||
        segments
          ?.filter((s) => s.type === "text")
          .map((s) => s.text)
          .join("") ||
        ""
      : "";
  const userSkillPrompt = useMemo(() => {
    if (role !== "you" || !youText) return null;
    const parsed = parseUserSkillPrompt(youText);
    if (!isManualSkillCommand(parsed.skillName)) return null;
    return parsed;
  }, [role, youText]);
  const userSkillChips = useMemo(
    () => userSkillChipBadges(skillBadges, userSkillPrompt?.skillNames || []),
    [skillBadges, userSkillPrompt?.skillNames],
  );
  const userDisplayText = userSkillPrompt ? userSkillPrompt.prompt : youText;
  const messageText = role === "you" ? youText : rawMessageText;
  const responseStatus = rawResponseStatus;
  const statusLooksLikeError =
    !message.manualAborted &&
    (responseStatus === "error" ||
      /^(Failed|Aborted):/i.test(messageText.trim()));
  const displayRole = statusLooksLikeError && role !== "you" ? "error" : role;
  const style = ROLE_STYLES[displayRole] || ROLE_STYLES.general;
  const retryPrompt = String(
    message.retryPrompt || message.retry_prompt || "",
  ).trim();
  const canRetry =
    retryAllowed &&
    Boolean(message.id) &&
    message.retryable !== false;
  const canSaveToScrapbook =
    role !== "you" &&
    role !== "system" &&
    role !== "divider" &&
    displayRole !== "error" &&
    messageComplete &&
    Boolean(String(messageText || "").trim()) &&
    Boolean(message?.id);
  const showActions = shouldShowMessageActions(message, messageComplete);
  const showFileChanges = shouldShowFileChanges(
    message,
    messageComplete,
    mergedFileChanges,
    { crewActive },
  );
  const showRelatedLinks = shouldShowPostCompletionExtras(
    message,
    messageComplete,
    messageEmbeds.length > 0,
  );
  const isPlanFlowMessage = !!planStep && role !== "you";
  const planFlowStatus = String(planStep?.status || "").toLowerCase();
  const goalState = role === "you" ? message.goalState : null;
  const specExecutionDetails =
    role === "you"
      ? message.specExecution || parseSpecExecutionText(youText)
      : null;
  const hasUserContext = userSkillChips.length > 0 || fileReferences.length > 0 ||
    (!isVisualFeedbackUserMessage(message) && attachments.length > 0);
  const userContext = role === "you" && hasUserContext ? (
    <>
      {userSkillChips.length > 0 && <UserSkillChips badges={userSkillChips} />}
      <UserFileReferenceChips references={fileReferences} />
      {!isVisualFeedbackUserMessage(message) && <UserAttachments attachments={attachments} />}
    </>
  ) : null;

  if (dockGoal && goalState && !hasUserContext) return null;

  return (
    <div
      data-message-id={message.id}
      data-message-role={displayRole}
      data-plan-status={isPlanFlowMessage ? planFlowStatus : undefined}
      className={cn(
        "codemini-conversation-message py-2 group/message",
        role === "you" && "flex justify-end mt-6",
        isPlanFlowMessage && "codemini-plan-flow",
      )}
    >
      {role === "you" ? (
        <div className={cn("flex max-w-[85%] flex-col items-end", goalState ? "w-[29rem]" : "w-fit")}>
          {goalState && !dockGoal ? (
            <GoalMessageCard goalState={goalState} turnActive={turnActive} onControl={actions.controlGoal}>
              {userContext}
            </GoalMessageCard>
          ) : specExecutionDetails ? (
            <SpecExecutionCard details={specExecutionDetails} />
          ) : (
            <div className="codemini-message-surface codemini-user-bubble w-fit max-w-full rounded-2xl px-4 py-2">
              {userContext && (
                <div
                  className={cn(
                    "flex max-w-full flex-col gap-2",
                    userDisplayText && "mb-3",
                  )}
                >
                  {userContext}
                </div>
              )}
              {userDisplayText && (
                isVisualFeedbackUserMessage(message) ? (
                  <VisualFeedbackUserContent
                    summaryText={userDisplayText}
                    modelText={message.modelText}
                    attachments={attachments}
                  />
                ) : (
                  <UserText text={userDisplayText} />
                )
              )}
              {startupTodos && <TodoList todos={startupTodos} />}
            </div>
          )}
          <MessageActions
            text={messageText}
            usage={usage}
            sdkProvider={sdkProvider}
            model={model}
            showUsage={messageComplete}
            retryPrompt={retryPrompt}
            messageId={message.id}
            canRetry={canRetry}
            canSaveToScrapbook={false}
            onRetry={onRetry}
            align="right"
            className={cn(
              "mt-1 min-h-8 opacity-0 pointer-events-none transition-opacity group-hover/message:pointer-events-auto group-hover/message:opacity-100 group-focus-within/message:pointer-events-auto group-focus-within/message:opacity-100",
              !showActions && "hidden",
            )}
          />
        </div>
      ) : (
        <div>
          <div className="codemini-reply-heading flex items-center gap-2 mb-3">
            {/* <span
              className={cn(
                "inline-flex h-5 items-center rounded-md border px-1.5 py-0 text-[10px] font-medium uppercase tracking-[0.04em]",
                style.badge,
              )}
            >
              {style.label}
            </span> */}
            {planStep?.title ? (
              <span className="min-w-0 truncate text-[12px] text-(--text-secondary)">
                {planStep.title}
              </span>
            ) : null}
            {planStep?.model ? (
              <span
                className="shrink-0 font-mono text-[10px] text-(--text-muted)"
                title={planStep.model}
              >
                {planStep.model}
              </span>
            ) : null}
            {ts && (
              <span className="text-[11px] text-(--text-muted)">{ts}</span>
            )}
          </div>

          <div className="flex flex-col">
            <SkillActivityList badges={skillBadges || []} />

            {hasAnswerFold ? (
              <>
                {answerLayout.items.map((item, i) => {
                  if (item.type === "fold") {
                    return (
                      <AnswerProcessFold
                        key={`fold-${i}`}
                        groups={item.groups}
                        durationMs={i === 0 ? preAnswerDuration : 0}
                      />
                    );
                  }
                  return renderGroupItem(item.group, i, pinnedProcess);
                })}
              </>
            ) : (
              renderLiveGroups(
                answerLayout.hasTodo ? answerLayout.items.map(item => item.group) : renderGroups,
                pinnedProcess,
              )
            )}

            {turnActive &&
              renderGroups.length === 0 &&
              !messageComplete &&
              !message.manualAborted && (
                <ResponseLoader
                  className="msg-body"
                  label={t("waitingResponse")}
                />
              )}

            {showFileChanges && (
              <FileChangesSummary changes={mergedFileChanges} />
            )}
            {message.manualAborted && (
              <p className="mt-2 text-xs text-(--text-muted)">
                {t("manualStopped")}
              </p>
            )}
            {!message.manualAborted && responseStatus === "aborted" && (
              <p className="mt-2 text-xs text-(--text-muted)">
                {t("requestAborted")}
              </p>
            )}
            <MessageActions
              text={messageText}
              usage={usage}
              sdkProvider={sdkProvider || planStep?.sdkProvider}
              model={model || planStep?.model}
              showUsage={showActions}
              sources={showRelatedLinks ? messageEmbeds : undefined}
              hideActions={!showActions}
              retryPrompt={retryPrompt}
              canRetry={canRetry}
              canSaveToScrapbook={canSaveToScrapbook}
              retrievedMemories={message.manualAborted ? [] : retrievedMemories}
              showFork
              canFork={!turnActive}
              messageId={message.id}
              onSaveToScrapbook={() =>
                actions.saveAssistantReplyToScrapbook({
                  messageId: message.id,
                  answerText: messageText,
                })
              }
              onRetry={onRetry}
              className={cn("mt-2 min-h-8", !showActions && !showRelatedLinks && "hidden")}
            />
          </div>
        </div>
      )}
    </div>
  );
});

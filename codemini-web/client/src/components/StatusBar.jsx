import {
  Brain,
  ChartLine,
  Code,
  Coffee,
  Lightning,
  LockOpen,
  Plug,
  ShieldWarning,
} from "@/lib/icons";
import { cn } from "@/lib/utils";
import { getModelLogo } from "@/lib/message-model-identity.js";
import { getCrewStatusBarText } from "@/lib/crew-progress-ui.js";
import { sessionInteractionStatus } from "@/lib/session-ui-state.js";
import { SessionInteractionIcon, SessionInteractionLabel } from "@/components/SessionInteractionIndicator.jsx";
import { t } from "../../i18n/index.js";

const STAGE_LIVE_CLASS = "linear-status-dot linear-status-dot--sm";

const SDK_LOGO_MAP = {
  "openai-compatible": "/logos/openai.svg",
  anthropic: "/logos/claude-color.svg",
};

function ModelLogo({ src, size = 13 }) {
  if (!src) return null;
  const needsLightBg = src.includes("kimi");
  return (
    <img
      src={src}
      alt=""
      width={size}
      height={size}
      className={cn(
        "shrink-0 rounded-sm object-contain",
        needsLightBg && "dark:bg-white",
      )}
    />
  );
}

export function StatusBar({ runtimeState, live, stageLabel, compaction }) {
  const rs = runtimeState || {};
  const mode = rs.mode || "normal";
  const approvalMode = rs.approvalMode || "auto";
  const used = rs.currentContextTokens || 0;
  const max = rs.maxContextTokens || 0;
  const estimatedPct = compaction?.contextPct;
  const showEstimate = Number.isFinite(estimatedPct);
  const livePct = Number.isFinite(rs.contextUsagePct)
    ? rs.contextUsagePct
    : max
      ? (used / max) * 100
      : 0;
  const pct = Math.round(showEstimate ? estimatedPct : livePct);
  const contextColor =
    pct < 40
      ? "bg-(--accent-green)"
      : pct < 75
        ? "bg-(--accent-orange)"
        : "bg-(--accent-red)";

  const modelLogo = getModelLogo(rs.model);
  const sdkLogo = SDK_LOGO_MAP[rs.sdkProvider];
  const isCoding = mode === "code" || mode === "plan" || mode === "coding" || mode === "spec";
  const WorkIcon = isCoding ? Code : Coffee;
  const workLabel = isCoding ? t("planMode") : t("normalExecutionMode");
  const ApprovalIcon =
    approvalMode === "full_access"
      ? LockOpen
      : approvalMode === "auto"
        ? Lightning
        : ShieldWarning;
  const approvalLabel =
    approvalMode === "full_access"
      ? t("fullAccessMode")
      : approvalMode === "auto"
        ? t("autoMode")
        : t("reviewMode");
  const crewStatusText = getCrewStatusBarText(rs, t);
  const statusText = live
    ? crewStatusText
      ? `${stageLabel} · ${crewStatusText}`
      : stageLabel
    : crewStatusText || t("idle");
  const statusLive = live || Boolean(crewStatusText);
  const interactionStatus = sessionInteractionStatus(rs);

  return (
    <div className="flex items-center gap-2.5 flex-1 min-w-0 text-[11px] text-(--text-muted) overflow-hidden">
      {/* <span className="hidden sm:inline-flex items-center gap-1 whitespace-nowrap">
        <WorkIcon size={13} className="shrink-0 opacity-70" />
        <span>{workLabel}</span>
      </span>
      <span className="hidden md:inline-flex items-center gap-1 whitespace-nowrap">
        <ApprovalIcon size={13} className="shrink-0 opacity-70" />
        <span>{approvalLabel}</span>
      </span> */}
      <span className="hidden xl:inline-flex items-center gap-1 whitespace-nowrap">
        {sdkLogo ? (
          <ModelLogo src={sdkLogo} />
        ) : (
          <Plug size={13} className="shrink-0 opacity-70" />
        )}
        <span>{rs.sdkProvider?.toUpperCase() || "-"}</span>
      </span>
      <span className="hidden lg:inline-flex items-center gap-1 whitespace-nowrap">
        {modelLogo ? (
          <ModelLogo src={modelLogo} />
        ) : (
          <Brain size={13} className="shrink-0 opacity-70" />
        )}
        <span>{rs.model?.toUpperCase() || "-"}</span>
      </span>

      {max > 0 && (
        <span
          className="hidden lg:inline-flex items-center gap-1 whitespace-nowrap"
          title={showEstimate ? t("compactContextEstimate") : undefined}
        >
          <ChartLine size={13} className="shrink-0 opacity-70" />
          <span>CTX</span>
          <span className="w-12 h-2 bg-white dark:bg-(--bg-hover) rounded-full overflow-hidden shadow-[inset_0_0_0_1px_var(--border-default)] dark:shadow-none">
            <span
              className={cn(
                "block h-full rounded-full transition-all",
                contextColor,
              )}
              style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
            />
          </span>
          <span>{showEstimate ? "≈" : ""}{pct}%</span>
        </span>
      )}
      {interactionStatus ? (
        <span role="status" data-interaction-status={interactionStatus} className="ml-auto inline-flex items-center gap-1.5 whitespace-nowrap">
          <SessionInteractionLabel status={interactionStatus} />
          <SessionInteractionIcon status={interactionStatus} />
        </span>
      ) : <span className="inline-flex items-center gap-1 ml-auto whitespace-nowrap">
        {statusLive ? (
          <span
            className={cn(STAGE_LIVE_CLASS, "shrink-0")}
            aria-hidden="true"
          />
        ) : (
          <span
            className="w-1.5 h-1.5 rounded-full shrink-0 bg-(--text-muted)"
            aria-hidden="true"
          />
        )}
        <span>{statusText}</span>
      </span>}
    </div>
  );
}

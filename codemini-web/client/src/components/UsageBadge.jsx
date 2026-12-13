import { useState } from "react";
import { ContextPanel } from "./ModelIdentityBadge.jsx";
import { useApp } from "@/context/app-context.jsx";
import { getContextUsage, getMessageModelIdentity, getModelLogo } from "@/lib/message-model-identity.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  buildUsagePanelModel,
  formatDurationMs,
  formatTokensPerSecond,
} from "../../../../src/core/usage-timing.js";
import { getLocale, t } from "../../i18n/index.js";

function formatUsageNumber(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "0";
  if (number >= 1_000_000)
    return `${(number / 1_000_000).toFixed(number >= 10_000_000 ? 0 : 1)}M`;
  if (number >= 1000)
    return `${(number / 1000).toFixed(number >= 10_000 ? 0 : 1)}k`;
  return String(Math.round(number));
}

function formatCacheRate(rate) {
  return `${(rate * 100).toFixed(1).replace(/\.0$/, "")}%`;
}

function formatGrouped(value) {
  const number = Math.max(0, Math.round(Number(value) || 0));
  const locale = getLocale() === "zh" ? "zh-CN" : "en-US";
  return number.toLocaleString(locale);
}

export function getUsageSummary(usage) {
  const model = buildUsagePanelModel(usage);
  if (!model) return null;
  const { tokens } = model;
  const labelParts = [`${formatUsageNumber(tokens.total)} ${t("usageTokens")}`];
  if (tokens.cacheUsageStatus === "reported") {
    const pct = (tokens.cacheHitRate || 0) * 100;
    labelParts.push(
      `${t("usageCache")} ${formatUsageNumber(tokens.cached)} (${pct.toFixed(1)}%)`,
    );
  } else if (tokens.input > 0) {
    labelParts.push(`${t("usageCache")} ${t("usageNotReported")}`);
  }
  return { label: labelParts.join(" · "), model };
}

function SegmentBar({ segments }) {
  const total = segments.reduce((sum, item) => sum + item.value, 0);
  if (total <= 0) return null;
  return (
    <div className="flex h-2 w-full overflow-hidden rounded-full bg-(--bg-primary)">
      {segments
        .filter((item) => item.value > 0)
        .map((item) => (
          <span
            key={item.key}
            className={item.className}
            style={{ width: `${(item.value / total) * 100}%` }}
          />
        ))}
    </div>
  );
}

function MetricRow({ label, value }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <span className="text-(--text-muted)">{label}</span>
      <span className="text-(--text-primary)">{value}</span>
    </div>
  );
}

function UsagePanel({ model }) {
  const { tokens, timing } = model;
  const tokenSegments = [
    { key: "input", value: tokens.barInput, className: "bg-(--accent-orange)" },
    { key: "output", value: tokens.output, className: "bg-(--accent-blue)" },
    { key: "cached", value: tokens.cached, className: "bg-(--accent-green)" },
  ];
  const tokenLegend = [
    { key: "input", label: t("usageInput"), value: tokens.input, dot: "bg-(--accent-orange)" },
    { key: "output", label: t("usageOutput"), value: tokens.output, dot: "bg-(--accent-blue)" },
    {
      key: "cached",
      label: t("usageCache"),
      value: tokens.cached,
      reported: tokens.cacheUsageStatus === "reported",
      dot: "bg-(--accent-green)",
    },
  ];
  const extraRows = [
    tokens.cacheWrite > 0 && [t("usageCacheWrite"), `${formatGrouped(tokens.cacheWrite)} ${t("usageTokens")}`],
    tokens.cacheMiss > 0 && [t("usageCacheMiss"), `${formatGrouped(tokens.cacheMiss)} ${t("usageTokens")}`],
    tokens.reasoning > 0 && [t("usageReasoning"), `${formatGrouped(tokens.reasoning)} ${t("usageTokens")}`],
    tokens.requests > 1 && [t("usageRequests").replace("{{count}}", tokens.requests), ""],
  ].filter(Boolean);

  const waitingPct = timing ? Math.min(100, Math.max(0, timing.waitingRatio * 100)) : 0;
  const generatingPct = Math.max(0, 100 - waitingPct);
  const showGeneratingSegment = timing && timing.generatingMs > 0 && generatingPct > 0;

  return (
    <div className="flex w-[280px] max-w-full flex-col gap-3 text-left text-[11px] leading-5">
      <section className="flex flex-col gap-2">
        <h3 className="text-[12px] font-semibold text-(--text-primary)">{t("usagePanelTitle")}</h3>
        <SegmentBar segments={tokenSegments} />
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-(--text-muted)">
          {tokenLegend.map((item) => (
            <span key={item.key} className="inline-flex items-center gap-1">
              <span className={`size-1.5 rounded-full ${item.dot}`} />
              {item.label} {item.reported === false ? t("usageNotReported") : formatGrouped(item.value)}
            </span>
          ))}
        </div>
        <div className="flex flex-col gap-0.5">
          <MetricRow label={t("usageInput")} value={`${formatGrouped(tokens.input)} ${t("usageTokens")}`} />
          <MetricRow label={t("usageOutput")} value={`${formatGrouped(tokens.output)} ${t("usageTokens")}`} />
          <MetricRow
            label={tokens.cacheHitRate != null ? `${t("usageCacheRead")} (${formatCacheRate(tokens.cacheHitRate)})` : t("usageCacheRead")}
            value={tokens.cacheUsageStatus === "reported"
              ? `${formatGrouped(tokens.cached)} ${t("usageTokens")}`
              : t("usageNotReported")}
          />
          <MetricRow label={t("usageTotal")} value={`${formatGrouped(tokens.total)} ${t("usageTokens")}`} />
          {extraRows.map((row) => (
            <MetricRow key={row[0]} label={row[0]} value={row[1]} />
          ))}
        </div>
      </section>
      {timing ? (
        <section className="flex flex-col gap-2">
          <h3 className="text-[12px] font-semibold text-(--text-primary)">{t("usageTimingTitle")}</h3>
          <div className="flex flex-col gap-1">
            {waitingPct >= 18 && waitingPct <= 82 ? (
              <div className="relative h-3.5">
                <span
                  className="absolute top-0 -translate-x-1/2 text-[10px] leading-none text-(--text-muted)"
                  style={{ left: `${waitingPct}%` }}
                >
                  {t("usageFirstToken")}
                </span>
              </div>
            ) : null}
            <div className="flex h-2 overflow-hidden rounded-full bg-(--bg-primary)">
              {waitingPct > 0 ? (
                <span className="bg-(--text-muted)" style={{ width: `${waitingPct}%` }} />
              ) : null}
              {showGeneratingSegment ? (
                <span className="bg-(--accent-blue)" style={{ width: `${generatingPct}%` }} />
              ) : null}
            </div>
            <div className="flex justify-between text-[10px] leading-none text-(--text-muted)">
              <span>{t("usageRequestSent")}</span>
              <span>{t("usageComplete")}</span>
            </div>
            <div className="flex flex-wrap gap-x-3 gap-y-1 text-(--text-muted)">
              <span className="inline-flex items-center gap-1">
                <span className="size-1.5 rounded-full bg-(--text-muted)" />
                {t("usageWaiting")} {formatDurationMs(timing.waitingMs)}
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="size-1.5 rounded-full bg-(--accent-blue)" />
                {t("usageGenerating")} {formatDurationMs(timing.generatingMs)}
              </span>
            </div>
          </div>
          <div className="flex flex-col gap-0.5">
            <MetricRow label={t("usageTotalResponse")} value={formatDurationMs(timing.totalMs)} />
            <MetricRow label={t("usageTtft")} value={formatDurationMs(timing.waitingMs)} />
            {timing.showTps ? (
              <MetricRow label={t("usageTps")} value={formatTokensPerSecond(timing.tps)} />
            ) : null}
          </div>
          {timing.showTps ? (
            <p className="text-[10px] leading-4 text-(--text-muted)">{t("usageTpsFootnote")}</p>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

function CurrentContext() {
  const { state } = useApp();
  return <ContextPanel context={getContextUsage(state.runtimeState)} />;
}

export function UsageBadge({ usage, sdkProvider, model, compact = false, className = "" }) {
  const [pinned, setPinned] = useState(false);
  const [hovered, setHovered] = useState(false);
  const summary = getUsageSummary(usage);
  if (compact) {
    const identity = getMessageModelIdentity({ sdkProvider, model });
    const logo = identity?.modelLogo || getModelLogo(model) || identity?.logo;
    const tokens = summary?.model.tokens;
    if (!summary && !model) return null;
    const panel = (
      <div className="flex w-[280px] max-w-full flex-col gap-3 text-[11px] leading-5">
        {model && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-(--border-default) pb-2 text-[11px]">
            {sdkProvider && (
              <span className="inline-flex items-center gap-1 text-(--text-muted)">
                {identity && <img src={identity.logo} alt="" className="size-[13px]" />}
                {identity?.sdkLabel || sdkProvider}
              </span>
            )}
            <span className="inline-flex min-w-0 items-center gap-1 break-all font-medium text-(--text-primary)">
              {logo && <img src={logo} alt="" className="size-[13px] shrink-0" />}
              {model}
            </span>
          </div>
        )}
        <CurrentContext />
        {summary && <UsagePanel model={summary.model} />}
      </div>
    );
    const panelClass = "w-fit max-w-[calc(100vw-2rem)] max-h-[min(75dvh,var(--radix-popper-available-height))] overflow-y-auto p-3 text-left font-normal text-pretty";
    return (
      <Popover open={pinned} onOpenChange={(next) => { setHovered(false); setPinned(next); }}>
        <Tooltip open={!pinned && hovered} onOpenChange={setHovered}>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <button type="button" className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-1 text-[11px] text-(--text-muted) hover:text-(--text-primary)">
                {logo && <img src={logo} alt="" className="size-[13px]" />}
                {tokens ? `${formatUsageNumber(tokens.total)} ${t("usageTokens")}` : t("modelPanelTitle")}
                {tokens?.cacheHitRate != null && (
                  <span>· {t("usageCache")} {formatCacheRate(tokens.cacheHitRate)}</span>
                )}
              </button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent side="bottom" className={panelClass}>{panel}</TooltipContent>
        </Tooltip>
        <PopoverContent aria-label={t("usagePanelTitle")} side="bottom" align="end" className={panelClass}>
          {panel}
        </PopoverContent>
      </Popover>
    );
  }
  if (!summary) return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className={`inline-flex h-8 max-w-full items-center truncate rounded-md px-1.5 text-[11px] text-(--text-muted) ${className}`.trim()}
        >
          {summary.label}
        </span>
      </TooltipTrigger>
      <TooltipContent
        side="bottom"
        sideOffset={6}
        className="w-fit max-w-[calc(100vw-2rem)] p-3 text-left font-normal text-pretty"
      >
        <UsagePanel model={summary.model} />
      </TooltipContent>
    </Tooltip>
  );
}

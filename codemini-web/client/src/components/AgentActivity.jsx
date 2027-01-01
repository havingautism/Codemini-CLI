import { useEffect, useRef, useState } from "react";
import {
  ArrowClockwise, CaretRight, ChatCircle, CheckCircle, CircleNotch, Clock,
  FolderSimple, MagnifyingGlass, ShieldWarning, Tray, WarningCircle, X, XCircle,
} from "@/lib/icons";
import "./agent-activity.css";
import { displaySessionTitle } from "@/lib/session-ui-state.js";
import { getLocale, t } from "../../i18n/index.js";

function relativeTime(at, now) {
  if (!at) return "";
  const minutes = Math.floor((now - at) / 60000);
  if (minutes < 1) return t("compactTimeNow");
  const format = new Intl.RelativeTimeFormat(getLocale(), { style: "short" });
  if (minutes < 60) return format.format(-minutes, "minute");
  if (minutes < 1440) return format.format(-Math.floor(minutes / 60), "hour");
  if (minutes < 10080) return format.format(-Math.floor(minutes / 1440), "day");
  return new Date(at).toLocaleDateString(getLocale(), { month: "short", day: "numeric" });
}

function projectLabel(path) {
  return path.split(/[\\/]/).filter(Boolean).at(-1) || t("generalChat");
}

const reasonIcons = {
  waiting_approval: ShieldWarning,
  waiting_input: ChatCircle,
  queued: Clock,
  completed: CheckCircle,
  aborted: XCircle,
};

function ActivityRow({ row, group, onOpen, now, unread }) {
  const { reason, path, at } = row;
  const project = projectLabel(path);
  const label = row.title || t("newChat");
  const title = row.unbound ? label : displaySessionTitle(label);
  const Icon = reasonIcons[reason] || (group === "running" ? CircleNotch : WarningCircle);
  const ProjectIcon = path ? FolderSimple : ChatCircle;
  const meta = [project, row.scheduled && t("scheduledTasks"), row.goal && "Goal", row.crew && "Crew"].filter(Boolean).join(" · ");
  return (
    <button type="button" onClick={() => onOpen(row)} title={[title, path].filter(Boolean).join("\n")}
      className="activity-row" data-group={group} data-reason={reason} data-unread={unread || undefined}>
      <span className="activity-indicator" aria-hidden="true">
        <Icon size={17} className={Icon === CircleNotch ? "motion-safe:animate-spin" : ""} />
      </span>
      <span className="activity-subject">
        {unread && <span role="img" aria-label={t("activityUnread")} className="activity-unread" />}
        <span className="truncate">{title}</span>
      </span>
      <span className="activity-project" title={path || project}>
        <ProjectIcon size={13} aria-hidden="true" className="shrink-0" />
        <span className="truncate">{meta}</span>
      </span>
      <span className="activity-reason">{t("activity_" + reason)}</span>
      <time dateTime={at ? new Date(at).toISOString() : undefined} title={at ? new Date(at).toLocaleString(getLocale()) : undefined}>
        {relativeTime(at, now)}
      </time>
      <CaretRight className="activity-arrow" size={15} aria-hidden="true" />
    </button>
  );
}

export default function AgentActivity({ activity, onOpen }) {
  const { groups, loading, failed, refresh } = activity;
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(20);
  const [now, setNow] = useState(Date.now);
  const inbox = useRef(null);
  const searchInput = useRef(null);
  function resetResults() {
    setLimit(20);
    inbox.current?.scrollTo({ top: 0 });
  }
  function closeSearch() {
    setQuery("");
    resetResults();
    searchInput.current?.focus();
  }
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  const term = query.trim().toLowerCase();
  const matches = Object.entries(groups).map(([group, rows]) => [
    group,
    term ? rows.filter(row =>
      [row.title, row.path, projectLabel(row.path), t("activity_" + row.reason)]
        .some(text => text.toLowerCase().includes(term))) : rows,
  ]);
  const total = matches.reduce((sum, [, rows]) => sum + rows.length, 0);
  const filters = [["all", total], ...matches.map(([group, rows]) => [group, rows.length])];
  const visible = matches.filter(([group, rows]) => rows.length && (filter === "all" || filter === group));
  const EmptyIcon = failed ? WarningCircle : loading ? CircleNotch : term ? MagnifyingGlass : Tray;
  return (
    <div ref={inbox} className="activity-inbox min-h-0 flex-1 overflow-y-auto" aria-busy={loading}>
      <div className="activity-content">
        <div className="activity-toolbar">
          <div className="activity-filters" role="group" aria-label={t("activityTitle")}>
            {filters.map(([value, count]) =>
              <button key={value} id={"activity-" + value} type="button" aria-pressed={value === filter}
                aria-label={t("activityTab_" + value)}
                aria-description={String(count)}
                onClick={() => { setFilter(value); resetResults(); }}>
                {t("activityTab_" + value)}
                {count > 0 && <span className="activity-count">{count}</span>}
              </button>)}
          </div>
          <div className="panel-search-field activity-search">
            <MagnifyingGlass size={15} className="shrink-0" />
            <input ref={searchInput} type="search" value={query} onChange={event => { setQuery(event.target.value); resetResults(); }}
              onKeyDown={event => { if (event.key === "Escape") closeSearch(); }}
              placeholder={t("activitySearch")} aria-label={t("activitySearch")}
              className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none" />
            {query && <button type="button" className="rail-tool" onClick={closeSearch}
              aria-label={t("activityClearSearch")} title={t("activityClearSearch")}><X size={14} /></button>}
          </div>
          <button type="button" className="rail-tool" onClick={refresh} disabled={loading} title={t("refresh")} aria-label={t("refresh")}>
            <ArrowClockwise size={15} className={loading ? "motion-safe:animate-spin" : ""} />
          </button>
        </div>
        {failed && visible.length > 0 && <p role="alert" className="mt-5 text-sm text-(--accent-red)">{t("activityFailed")}</p>}
        {!visible.length && <div className="activity-empty" role={failed ? "alert" : "status"}>
          <EmptyIcon size={30} aria-hidden="true" className={loading ? "motion-safe:animate-spin" : ""} />
          <p>{t(loading ? "loading" : failed ? "activityFailed" : term ? "activityNoMatches" : "activityEmpty_" + filter)}</p>
          {!loading && (failed || term || filter !== "all") && <button type="button"
            onClick={failed ? refresh : term ? closeSearch : () => { setFilter("all"); resetResults(); }}>
            {t(failed ? "retry" : term ? "activityClearSearch" : "activityShowAll")}
          </button>}
          {!loading && !failed && !term && filter === "all" && <span>{t("activityEmptyHint")}</span>}
        </div>}
        {visible.map(([group, rows]) => (
          <section key={group} className="activity-section">
            <h2 className={filter === "all" ? "activity-heading" : "sr-only"}>
              {t("activityTab_" + group)}
              <span className="activity-count">{rows.length}</span>
            </h2>
            <div className="activity-list">
              {(group === "recent" ? rows.slice(0, limit) : rows).map(row =>
                <ActivityRow key={row.id} row={row} group={group} onOpen={onOpen} now={now} unread={activity.unread.has(row.id)} />)}
              {group === "recent" && rows.length > limit && <button type="button"
                className="activity-more"
                onClick={() => setLimit(n => n + 20)}>{t("activityMore")}</button>}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

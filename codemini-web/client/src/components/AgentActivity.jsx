import { useEffect, useRef, useState } from "react";
import { ArrowClockwise, Check, CircleNotch, Clock, MagnifyingGlass, WarningCircle, X, XCircle } from "@/lib/icons";
import "./agent-activity.css";
import { splitEmojiTitle } from "@/lib/emoji-title.js";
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

function ActivityRow({ row, group, onOpen, now, unread }) {
  const { reason, path, at } = row;
  const project = path.split(/[\\/]/).filter(Boolean).at(-1) || t("generalChat");
  const title = (/^\p{Extended_Pictographic}/u.test(row.title) ? splitEmojiTitle(row.title).title : row.title) || t("newChat");
  const Icon = reason === "queued" ? Clock : group === "running" ? CircleNotch
    : reason === "completed" ? Check : reason === "aborted" ? XCircle : WarningCircle;
  const meta = [project, row.scheduled && t("scheduledTasks"), row.goal && "Goal", row.crew && "Crew"].filter(Boolean).join(" · ");
  return (
    <button type="button" onClick={() => onOpen(row)} title={[title, path].filter(Boolean).join("\n")}
      className="activity-row" data-group={group} data-reason={reason} data-unread={unread || undefined}>
      <span className="activity-indicator">
        {unread ? <span role="img" aria-label={t("activityUnread")} className="activity-unread" />
          : group === "attention" ? <span className="activity-pending" />
          : <Icon size={15} className={Icon === CircleNotch ? "motion-safe:animate-spin" : ""} aria-hidden="true" />}
      </span>
      <span className="activity-subject truncate">{title}</span>
      <span className="activity-project truncate" title={path || project}>{meta}</span>
      <span className="activity-reason">{t("activity_" + reason)}</span>
      <time dateTime={at ? new Date(at).toISOString() : undefined} title={at ? new Date(at).toLocaleString(getLocale()) : undefined}>
        {relativeTime(at, now)}
      </time>
    </button>
  );
}

export default function AgentActivity({ activity, onOpen }) {
  const { groups, loading, failed, refresh } = activity;
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const searchButton = useRef(null);
  function closeSearch() {
    setQuery("");
    setSearching(false);
    searchButton.current?.focus();
  }
  const [limit, setLimit] = useState(20);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  const term = query.trim().toLowerCase();
  const visible = Object.entries(groups)
    .filter(([group]) => filter === "all" || filter === group)
    .map(([group, rows]) => [group, rows.filter(row =>
      !term || [row.title, row.path, t("activity_" + row.reason)].some(text => text.toLowerCase().includes(term)))])
    .filter(([, rows]) => rows.length);
  return (
    <div className="activity-inbox min-h-0 flex-1 overflow-y-auto" aria-busy={loading}>
      <div className="activity-content">
        <div className="activity-toolbar">
          <div className="activity-filters" role="group" aria-label={t("activityTitle")}>
            {["all", ...Object.keys(groups)].map(value =>
              <button key={value} id={"activity-" + value} type="button" aria-pressed={value === filter}
                onClick={() => { setFilter(value); setLimit(20); }}>
                {t("activityTab_" + value)}
              </button>)}
          </div>
          {searching && <label className="panel-search-field activity-search">
            <MagnifyingGlass size={15} className="shrink-0" />
            <input type="search" autoFocus value={query} onChange={event => setQuery(event.target.value)}
              onKeyDown={event => { if (event.key === "Escape") closeSearch(); }}
              placeholder={t("activitySearch")} aria-label={t("activitySearch")}
              className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none" />
          </label>}
          <button type="button" ref={searchButton} className="rail-tool" onClick={() => searching ? closeSearch() : setSearching(true)}
            aria-expanded={searching} aria-label={t(searching ? "activityCloseSearch" : "activitySearch")} title={t(searching ? "activityCloseSearch" : "activitySearch")}>
            {searching ? <X size={15} /> : <MagnifyingGlass size={16} />}
          </button>
          <button type="button" className="rail-tool" onClick={refresh} disabled={loading} title={t("refresh")} aria-label={t("refresh")}>
            <ArrowClockwise size={15} className={loading ? "motion-safe:animate-spin" : ""} />
          </button>
        </div>
        {failed && <p role="alert" className="mt-5 text-sm text-(--accent-red)">{t("activityFailed")}</p>}
        {!visible.length && !failed && <p role="status" className="py-24 text-center text-sm text-muted-foreground">
          {t(loading ? "loading" : term ? "activityNoMatches" : "activityEmpty_" + filter)}
        </p>}
        {visible.map(([group, rows]) => (
          <section key={group} className="activity-section">
            <h2 className={filter === "all" ? "activity-heading" : "sr-only"}>
              {t("activityTab_" + group)}
              <span className="font-normal tabular-nums">{rows.length}</span>
            </h2>
            {(group === "recent" ? rows.slice(0, limit) : rows).map(row =>
              <ActivityRow key={row.id} row={row} group={group} onOpen={onOpen} now={now} unread={activity.unread.has(row.id)} />)}
            {group === "recent" && rows.length > limit && <button type="button"
              className="w-full py-3 text-[13px] text-muted-foreground hover:text-foreground"
              onClick={() => setLimit(n => n + 20)}>{t("activityMore")}</button>}
          </section>
        ))}
      </div>
    </div>
  );
}

import { ThreadSearch } from "@/components/assistant-ui/elements/thread-search";
import { useEffect, useRef, useState } from "react";
import { MagnifyingGlass } from "@/lib/icons";
import { Inbox } from "lucide-react";
import { fetchSidebarSessionSearch } from "@/hooks/use-api.js";
import { displaySessionTitle, isSidebarChatSessionActive } from "@/lib/session-ui-state.js";
import { t } from "../../i18n/index.js";

export function SidebarSessionSearch({ children, currentSessionId, currentView, onPick, onOpenActivity, attentionCount = 0, unreadActivity }) {
  const [open, setOpen] = useState(false);
  const [activeId, setActiveId] = useState(null);
  const [text, setText] = useState("");
  const [cursor, setCursor] = useState(null);
  const [page, setPage] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const triggerRef = useRef(null);
  const inputRef = useRef(null);
  const query = text.trim();

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    setPage((previous) => ({
      query,
      sessions: previous?.query === query && cursor ? previous.sessions : [],
      nextCursor: previous?.query === query && cursor ? previous.nextCursor : null,
      loading: true,
      error: false,
    }));
    const timer = setTimeout(async () => {
      try {
        const result = await fetchSidebarSessionSearch(query, cursor, controller.signal);
        if (controller.signal.aborted) return;
        setPage((previous) => ({
          query,
          sessions: cursor ? [...previous.sessions, ...result.sessions] : result.sessions,
          nextCursor: result.nextCursor,
          loading: false,
          error: false,
        }));
      } catch {
        if (controller.signal.aborted) return;
        setPage((previous) => ({ ...previous, loading: false, error: true }));
      }
    }, cursor ? 0 : 150);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, cursor, attempt]);

  const result = page?.query === query ? page : null;
  const rows = result?.sessions ?? [];
  const selectable = rows.filter(row => row.scheduledStatus !== "running");
  const selected = selectable.find(row => row.id === activeId)
    ?? selectable.find(row => isSidebarChatSessionActive(row.id, currentSessionId, currentView))
    ?? selectable[0];
  const loading = Boolean(query) && (!result || result.loading);

  function closeSearch(restoreFocus) {
    setOpen(false);
    setActiveId(null);
    setText("");
    setCursor(null);
    setPage(null);
    if (restoreFocus) requestAnimationFrame(() => triggerRef.current?.focus());
  }

  function choose(session) {
    if (!session || session.scheduledStatus === "running") return;
    closeSearch(false);
    onPick(session.id);
  }

  return (
    <>
      {!open ? <div className="codemini-sidebar-search mx-2.5 mb-1 shrink-0">
        <span className="codemini-sidebar-search-label" aria-hidden={open}>{t("sessions")}</span>
        <button type="button" onClick={onOpenActivity} title={t("activityTitle")}
          aria-current={currentView === "activity" ? "page" : undefined}
          className="ml-auto flex h-(--sidebar-search-size) items-center gap-1.5 px-2 text-xs hover:text-foreground aria-[current=page]:font-medium aria-[current=page]:text-foreground">
          <Inbox size={15} aria-hidden="true" />
          {t("activityShort")}
          {attentionCount > 0 && <span className="font-medium text-(--accent-orange) tabular-nums">{attentionCount}</span>}
          {unreadActivity > 0 && <span className="size-1.5 rounded-full bg-(--accent-blue)" role="img" aria-label={t("activityUnread")} />}
        </button>
        <button
          ref={triggerRef}
          type="button"
          className="codemini-sidebar-search-trigger"
          aria-label={t("sidebarSearchSessions")}
          title={t("sidebarSearchSessions")}
          aria-expanded={open}
          inert={open}
          onClick={() => setOpen(true)}
        >
          <MagnifyingGlass size={15} aria-hidden="true" />
        </button>
      </div> : (
        <ThreadSearch
          inputRef={inputRef}
          query={text}
          placeholder={t("sidebarSearchPlaceholder")}
          closeLabel={t("sidebarCloseSearch")}
          onClose={() => closeSearch(true)}
          onQueryChange={next => {
            if (next.trim() !== query) {
              setCursor(null);
              setPage(null);
              setActiveId(null);
            }
            setText(next);
          }}
          activeId={selected?.id}
          onActiveChange={setActiveId}
          onSelect={id => choose(rows.find(row => row.id === id))}
          threads={rows.map(session => ({
            id: session.id,
            title: displaySessionTitle(session.title || session.preview || t("emptyChat")),
            preview: session.matchPreview?.replace(/\s+/g, " ").trim(),
            group: session.isGeneral ? t("generalChat") : session.projectDir?.split(/[\\/]/).filter(Boolean).at(-1),
            disabled: session.scheduledStatus === "running",
            hint: session.scheduledStatus === "running" ? t("scheduledSessionRunningHint") : undefined,
          }))}
        >
          {loading && <p role="status" className="px-2 py-2 text-xs text-(--text-muted)">{t("loading")}</p>}
          {!loading && result?.error && (
            <button type="button" className="px-2 py-2 text-start text-xs text-(--text-secondary)" onClick={() => setAttempt((value) => value + 1)}>
              {t("loadMoreSessionsError")}
            </button>
          )}
          {!loading && result && !result.error && !rows.length && (
            <p role="status" className="px-2 py-2 text-xs text-(--text-muted)">{t("sidebarNoMatchingSessions")}</p>
          )}
          {query && Array.from(query).length < 3 && (
            <p className="px-2 py-1 text-xs text-(--text-muted)">{t("sidebarSearchShortQuery")}</p>
          )}
          {!loading && result?.nextCursor && !result.error && (
            <button type="button" className="px-2 py-2 text-start text-xs text-(--text-secondary)" onClick={() => setCursor(result.nextCursor)}>
              {t("showMoreSessions")}
            </button>
          )}
        </ThreadSearch>
      )}
      <div className={query ? "hidden" : "contents"}>{children}</div>
    </>
  );
}

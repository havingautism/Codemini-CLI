import { GenerationLoader } from "@/components/assistant-ui/elements/loading-state";
import { Suspense, createContext, lazy, memo, use, useRef, useEffect, useState, useMemo, useCallback } from "react";
import { GitBranch } from "@/lib/icons";
import { Spinner } from "@/components/ui/spinner";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScroller,
} from "@/components/ui/message-scroller";
import { cn } from "@/lib/utils";
import { hasConversationContent, isSupersededWaitingResponse } from "@/lib/chat-empty-state.js";
import { getActiveMessageIndex } from "@/lib/chat-navigation.js";
import { reuseChatMessageRows } from "@/lib/chat-message-rows.js";
import { t } from "../../i18n/index.js";
import { useGitWorkspace } from "@/hooks/use-git-workspace.js";
import { HomeEmptyVisual } from "./HomeEmptyVisual.jsx";
import { HomeEmptyCaption } from "./HomeEmptyCaption.jsx";
import { latestRetryableMessageId } from "../../../shared/transcript-segments.js";

const MessageBubble = lazy(() =>
  import("./MessageBubble").then((module) => ({
    default: module.MessageBubble,
  })),
);
const LatestMessageContext = createContext(null);

function TranscriptMessage({ latest, message, ...props }) {
  const latestMessage = latest ? use(LatestMessageContext) : null;
  return <MessageBubble message={latestMessage?.id === message.id ? latestMessage : message} {...props} />;
}

function truncate(text, max = 36) {
  const s = String(text || "")
    .replace(/\n/g, " ")
    .trim();
  return s.length > max ? s.slice(0, max) + "..." : s;
}

function resolveUserAnchorId(messages, messageId) {
  const targetIndex = messages.findIndex((message) => message?.id === messageId);
  if (targetIndex < 0) return messageId;
  if (messages[targetIndex]?.role === "you") return messageId;
  const userMessage = [...messages.slice(0, targetIndex)]
    .reverse()
    .find((message) => message?.role === "you");
  return userMessage?.id || messageId;
}

function isAnchorReady(viewport, anchorId) {
  const anchorEl = viewport?.querySelector(`[data-message-id="${anchorId}"]`);
  if (!anchorEl) return false;
  const itemEl = anchorEl.closest('[data-slot="message-scroller-item"]');
  return (itemEl?.getBoundingClientRect().height || anchorEl.getBoundingClientRect().height) > 0;
}

function UserMessageNav({ userMessages, activeNavIndex, scrollToMessage }) {
  const [expanded, setExpanded] = useState(false);
  const [hoveredIndex, setHoveredIndex] = useState(-1);
  const hideTimerRef = useRef(null);
  const currentPosition = activeNavIndex >= 0 ? activeNavIndex + 1 : 1;
  const positionLabel = t("quickJumpPosition")
    .replace("{current}", currentPosition)
    .replace("{total}", userMessages.length);

  const handleMouseEnter = useCallback(() => {
    clearTimeout(hideTimerRef.current);
    setExpanded(true);
  }, []);

  const handleMouseLeave = useCallback(() => {
    hideTimerRef.current = setTimeout(() => {
      setExpanded(false);
      setHoveredIndex(-1);
    }, 150);
  }, []);

  const handleFocusCapture = useCallback(() => {
    clearTimeout(hideTimerRef.current);
    setExpanded(true);
  }, []);

  const handleBlurCapture = useCallback((event) => {
    if (event.currentTarget.contains(event.relatedTarget)) return;
    setExpanded(false);
    setHoveredIndex(-1);
  }, []);

  useEffect(() => {
    return () => clearTimeout(hideTimerRef.current);
  }, []);

  if (userMessages.length <= 1) return null;

  return (
    <nav
      aria-label={t("quickJump")}
      className="pointer-events-auto absolute right-2 top-1/2 z-30 flex -translate-y-1/2 items-center gap-1.5"
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onFocusCapture={handleFocusCapture}
      onBlurCapture={handleBlurCapture}
    >
      {expanded && (
        <div className="max-h-[60vh] w-48 overflow-hidden rounded-[10px] bg-(--bg-primary) p-1 shadow-[var(--shadow-overlay)]">
          <div className="flex h-7 items-center gap-2 px-2 text-[10px] text-(--text-muted)">
            <span className="min-w-0 flex-1 truncate font-medium">{t("quickJump")}</span>
            <span className="shrink-0 tabular-nums">{positionLabel}</span>
          </div>
          <div className="flex max-h-[calc(60vh-2.25rem)] flex-col gap-1 overflow-y-auto">
            {userMessages.map((um, i) => {
              const isActive = i === activeNavIndex;
              const messageText = um.text || "...";
              return (
                <button
                  key={um.id}
                  type="button"
                  data-quick-jump-id={um.id}
                  aria-current={isActive ? "location" : undefined}
                  aria-label={`${i + 1}. ${messageText}`}
                  title={messageText}
                  onClick={() => scrollToMessage(um.id, { navIndex: i })}
                  onMouseEnter={() => setHoveredIndex(i)}
                  onMouseLeave={() => setHoveredIndex(-1)}
                  className={cn(
                    "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] leading-4 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/50",
                    isActive
                      ? "bg-primary/10 text-(--text-primary)"
                      : "text-(--text-muted) hover:bg-(--bg-hover) hover:text-(--text-primary)",
                  )}
                >
                  <span
                    className={cn(
                      "size-1.5 shrink-0 rounded-full transition-colors",
                      isActive ? "bg-primary" : "bg-(--text-muted) opacity-45",
                    )}
                    aria-hidden="true"
                  />
                  <span className="min-w-0 flex-1 truncate">{messageText}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="flex flex-col items-end gap-1 rounded-full px-1 py-2 transition-[background-color,box-shadow] hover:bg-(--bg-primary)/85 hover:shadow-[var(--shadow-default)] focus-within:bg-(--bg-primary)/85 focus-within:shadow-[var(--shadow-default)]">
        {userMessages.map((um, i) => (
          <button
            key={um.id}
            type="button"
            data-quick-jump-id={um.id}
            aria-current={i === activeNavIndex ? "location" : undefined}
            aria-label={`${t("quickJump")} ${i + 1}: ${um.text || "..."}`}
            title={um.text || "..."}
            onClick={() => scrollToMessage(um.id, { navIndex: i })}
            onMouseEnter={() => setHoveredIndex(i)}
            onMouseLeave={() => setHoveredIndex(-1)}
            className="group flex h-4 w-7 cursor-pointer items-center justify-end rounded-full focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/50"
          >
            <span
              aria-hidden="true"
              className={cn(
                "h-0.5 rounded-full transition-[width,background-color] duration-150",
                i === activeNavIndex
                  ? "w-5 bg-primary"
                  : hoveredIndex === i
                    ? "w-4 bg-primary/60"
                    : "w-2 bg-(--text-muted) opacity-70 group-hover:w-3 group-hover:opacity-100",
              )}
            />
          </button>
        ))}
      </div>
    </nav>
  );
}

function GitWorkspaceHint() {
  const git = useGitWorkspace();
  if (git.isLoading) {
    return (
      <div className="mt-3 flex items-center justify-center gap-2 text-[12px] text-(--text-muted)">
        <Spinner className="size-3.5" />
        <span>{t("gitDiffLoading")}</span>
      </div>
    );
  }
  if (git.isError) {
    return (
      <p className="mt-3 text-center text-[12px] text-(--accent-red)">
        {git.error || t("gitStatusLoadFailed")}
      </p>
    );
  }
  if (!git.isGit) return null;
  return (
    <div className="mt-3 flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 text-[12px] text-(--text-muted)">
      <span className="inline-flex items-center gap-1.5">
        <GitBranch size={13} />
        <span className="break-all">{git.branch}</span>
      </span>
      {git.dirty ? (
        <>
          {git.staged > 0 && (
            <span className="inline-flex items-center gap-1 text-(--git-added-text)">
              <span className="size-1.5 rounded-full bg-current" />
              {t("gitStaged")} {git.staged}
            </span>
          )}
          {git.modified > 0 && (
            <span className="inline-flex items-center gap-1 text-(--git-modified-text)">
              <span className="size-1.5 rounded-full bg-current" />
              {t("gitModified")} {git.modified}
            </span>
          )}
          {git.untracked > 0 && (
            <span className="inline-flex items-center gap-1">
              <span className="size-1.5 rounded-full bg-current" />
              {t("gitUntracked")} {git.untracked}
            </span>
          )}
        </>
      ) : (
        <span className="inline-flex items-center gap-1">
          <span className="size-1.5 rounded-full bg-(--accent-green)" />
          {t("gitClean")}
        </span>
      )}
    </div>
  );
}

const ChatPanelContent = memo(function ChatPanelContent({
  messages,
  projectCwd,
  skills = [],
  messagesLoading,
  isGeneral = false,
  targetMessageId = "",
  dockedTodoMessageId = "",
  dockedGoalMessageId = "",
  busy = false,
  onTargetMessageHandled,
  onRetryMessage,
}) {
  const scrollRef = useRef(null);
  const scrollRafRef = useRef(0);
  const messageRectsRef = useRef(new Map());
  const [activeNavIndex, setActiveNavIndex] = useState(-1);
  const [pendingScrollTargetId, setPendingScrollTargetId] = useState("");
  const { pauseFollowEnd } = useMessageScroller();
  const hasConversation = useMemo(
    () => hasConversationContent(messages),
    [messages],
  );
  const retryableMessageId = useMemo(() => busy ? null : latestRetryableMessageId(messages), [busy, messages]);

  const userMessages = useMemo(
    () =>
      messages
        .filter((m) => m.role === "you")
        .map((m) => ({
          id: m.id,
          text: truncate(
            m.text ||
              m.segments
                ?.filter((s) => s.type === "text")
                .map((s) => s.text)
                .join("") ||
              "",
          ),
        })),
    [messages],
  );

  const retrievedMemoriesByReplyId = useMemo(() => {
    const byReplyId = new Map();
    let current = [];
    for (const message of messages) {
      if (message?.role === "you") {
        current = Array.isArray(message.memoryInject?.retrieved)
          ? message.memoryInject.retrieved
          : [];
      } else if (current.length && message?.id) {
        byReplyId.set(message.id, current);
      }
    }
    return byReplyId;
  }, [messages]);

  const scrollToMessage = useCallback((msgId, { behavior = "smooth", navIndex } = {}) => {
    const el = scrollRef.current?.querySelector(`[data-message-id="${msgId}"]`);
    if (!el) return;
    pauseFollowEnd();
    if (navIndex !== undefined) setActiveNavIndex(navIndex);
    el.scrollIntoView({ behavior, block: "center" });
  }, [pauseFollowEnd]);

  const userMessageCount = userMessages.length;
  const measureScrollState = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const { scrollTop, clientHeight, scrollHeight } = el;
    const isAtTop = scrollTop <= 2;
    const isAtBottom = scrollTop + clientHeight >= scrollHeight - 2;
    const cache = messageRectsRef.current;
    if (!userMessageCount || isAtTop || isAtBottom) {
      if (cache.size) cache.clear();
      setActiveNavIndex(!userMessageCount ? -1 : isAtTop ? 0 : userMessageCount - 1);
      return;
    }
    const userEls = el.querySelectorAll(
      '[data-message-id][class*="justify-end"]',
    );
    // Use getBoundingClientRect instead of offsetTop because
    // MessageScrollerItem has content-visibility:auto which skips
    // layout for off-screen items, causing offsetTop to return 0
    // for elements inside skipped containers.
    const viewportRect = el.getBoundingClientRect();
    // Only (re)measure user messages near the viewport: off-screen entries
    // reuse their cached client rect translated by the scroll delta, so we
    // avoid forcing layout on far-away messages on every scroll. Translated
    // rects of far-off-screen messages never win the closest-to-center pick;
    // anything near the viewport is measured fresh.
    const margin = Math.max(clientHeight * 2, 480);
    const messageRects = [];
    const seenIds = new Set();
    userEls.forEach((userEl) => {
      const id = userEl.getAttribute("data-message-id");
      seenIds.add(id);
      const prev = cache.get(id);
      const delta = prev ? scrollTop - prev.scrollTop : 0;
      const prevTop = prev ? prev.top - delta : null;
      const prevBottom = prev ? prev.bottom - delta : null;
      const nearViewport =
        prevTop === null ||
        (prevBottom >= viewportRect.top - margin &&
          prevTop <= viewportRect.bottom + margin);
      if (nearViewport) {
        const rect = userEl.getBoundingClientRect();
        cache.set(id, { top: rect.top, bottom: rect.bottom, scrollTop });
        messageRects.push(rect);
      } else {
        messageRects.push({ top: prevTop, bottom: prevBottom });
      }
    });
    // Drop cache entries for messages that left the conversation.
    for (const id of cache.keys()) {
      if (!seenIds.has(id)) cache.delete(id);
    }
    setActiveNavIndex(
      getActiveMessageIndex({
        viewportTop: viewportRect.top,
        viewportHeight: viewportRect.height,
        messageRects,
      }),
    );
  }, [userMessageCount]);

  // rAF-throttled scroll handler: at most one measurement per frame, so
  // bursts of scroll events do not each trigger full layout work.
  const handleScroll = useCallback(() => {
    if (scrollRafRef.current) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = 0;
      measureScrollState();
    });
  }, [measureScrollState]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", handleScroll);
      if (scrollRafRef.current) {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = 0;
      }
    };
  }, [handleScroll]);

  const messageCount = messages.length;
  useEffect(() => {
    if (!messagesLoading) handleScroll();
  }, [handleScroll, messageCount, messagesLoading]);

  useEffect(() => {
    const nextTargetId = String(targetMessageId || "").trim();
    if (!nextTargetId) return;
    setPendingScrollTargetId(nextTargetId);
  }, [targetMessageId]);

  const anchorId = pendingScrollTargetId
    ? resolveUserAnchorId(messages, pendingScrollTargetId)
    : "";
  useEffect(() => {
    if (!anchorId || messagesLoading) return;
    const viewport = scrollRef.current;
    if (!viewport) return;
    let settleTimer;
    let jumpFinishTimer;
    const handleScrollEnd = () => {
      viewport.removeEventListener("scrollend", handleScrollEnd);
      clearTimeout(jumpFinishTimer);
      const anchor = viewport.querySelector(`[data-message-id="${anchorId}"]`);
      const anchorRect = anchor?.getBoundingClientRect();
      const viewportRect = viewport.getBoundingClientRect();
      if (anchorRect && (anchorRect.bottom <= viewportRect.top || anchorRect.top >= viewportRect.bottom)) {
        // Off-screen messages can change height as the smooth scroll reveals them.
        const centerOffset = anchorRect.top + anchorRect.height / 2 - (viewportRect.top + viewportRect.height / 2);
        viewport.scrollTo({ top: viewport.scrollTop + centerOffset, behavior: "instant" });
      }
      setPendingScrollTargetId("");
      onTargetMessageHandled?.();
    };

    const scheduleJump = () => {
      clearTimeout(settleTimer);
      settleTimer = setTimeout(() => {
        if (!isAnchorReady(viewport, anchorId)) return;
        observer.disconnect();
        viewport.addEventListener("scrollend", handleScrollEnd);
        jumpFinishTimer = setTimeout(handleScrollEnd, 1500);
        scrollToMessage(anchorId);
      }, 80);
    };
    const observer = new ResizeObserver(scheduleJump);
    observer.observe(viewport);
    if (viewport.firstElementChild) observer.observe(viewport.firstElementChild);
    scheduleJump();

    return () => {
      observer.disconnect();
      viewport.removeEventListener("scrollend", handleScrollEnd);
      clearTimeout(settleTimer);
      clearTimeout(jumpFinishTimer);
    };
  }, [anchorId, messagesLoading, onTargetMessageHandled, pendingScrollTargetId, scrollToMessage]);

  const messageRows = useMemo(() => messages.map((msg, index) => {
    if (isSupersededWaitingResponse(messages, index)) return null;
    return (
      <MessageScrollerItem
        key={msg.id}
        disableVirtualization={msg.id === anchorId}
        data-msg-scroll-id={msg.id}
        data-scroll-anchor-id={msg.id}
      >
        <TranscriptMessage
          latest={index === messages.length - 1}
          message={msg}
          retrievedMemories={retrievedMemoriesByReplyId.get(msg.id)}
          onRetry={onRetryMessage}
          dockGoal={msg.id === dockedGoalMessageId}
          dockTodo={Boolean(dockedTodoMessageId) && msg.id === dockedTodoMessageId}
          turnActive={busy}
          retryAllowed={!busy && msg.id === retryableMessageId}
        />
      </MessageScrollerItem>
    );
  }), [messages, anchorId, retrievedMemoriesByReplyId, onRetryMessage, dockedTodoMessageId, dockedGoalMessageId, busy, retryableMessageId]);

  return (
    <div className="flex-1 relative overflow-hidden">
      {messagesLoading && !hasConversation && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <ConversationLoader />
        </div>
      )}
      {!messagesLoading && !hasConversation && (
        <div className="absolute inset-0 z-10 overflow-y-auto">
          {isGeneral ? (
            <HomeEmptyVisual>
              <HomeEmptyCaption
                promptKey="askAnythingGeneralPrompts"
                className="codemini-home-empty-title"
              />
            </HomeEmptyVisual>
          ) : (
            <HomeEmptyVisual>
              <HomeEmptyCaption
                promptKey="buildInProjectPrompts"
                vars={{ project: String(projectCwd || "").split(/[/\\]/).filter(Boolean).pop() || t("currentProject") }}
                className="codemini-home-empty-title"
              />
              <GitWorkspaceHint />
            </HomeEmptyVisual>
          )}
        </div>
      )}
      <MessageScroller>
        <MessageScrollerViewport ref={scrollRef}>
          <MessageScrollerContent className="gap-0 py-[32px_0_24px]">
            <div className="w-[calc(100%_-_32px)] max-w-[var(--conversation-width)] sm:w-[calc(100%_-_64px)] mx-auto">
              <Suspense fallback={null}>
                {messageRows}
              </Suspense>
            </div>
          </MessageScrollerContent>
        </MessageScrollerViewport>
        <MessageScrollerButton className="bottom-2" />
      </MessageScroller>
      <UserMessageNav
        userMessages={userMessages}
        activeNavIndex={activeNavIndex}
        scrollToMessage={scrollToMessage}
      />
    </div>
  );
});

function ConversationLoader() {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = setInterval(() => setTick(value => value + 3), 240);
    return () => clearInterval(timer);
  }, []);
  return <GenerationLoader role="status" label={t("loading")} tick={tick} />;
}

export function ChatPanel({ messages, busy, ...props }) {
  const [previousRows, setPreviousRows] = useState(messages);
  const rows = reuseChatMessageRows(previousRows, messages, busy);
  if (rows !== previousRows) setPreviousRows(rows);

  const hasScrollTarget = Boolean(String(props.targetMessageId || "").trim());
  return (
    <LatestMessageContext.Provider value={messages.at(-1)}>
      <MessageScrollerProvider initialFollowEnd={!hasScrollTarget}>
        <ChatPanelContent {...props} messages={rows} busy={busy} />
      </MessageScrollerProvider>
    </LatestMessageContext.Provider>
  );
}

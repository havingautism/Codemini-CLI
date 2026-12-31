import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchActivity } from "./use-api.js";
import { buildActivity } from "../lib/agent-activity.js";

export function useActivity({ currentView, currentSessionId, sessions, sessionRuntimeById, scheduledRevision }) {
  const [snapshot, setSnapshot] = useState([]);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const refresh = useCallback(() => setRevision(n => n + 1), []);
  const open = currentView === "activity";
  const previous = useRef({});
  const [unread, setUnread] = useState(() => new Set());
  useEffect(() => {
    const before = previous.current;
    previous.current = sessionRuntimeById;
    setUnread(existing => {
      const next = new Set(existing);
      for (const [id, runtime] of Object.entries(sessionRuntimeById)) {
        if (runtime.status !== "completed" || (currentView === "chat" && currentSessionId === id)) next.delete(id);
        else if (before[id]?.busy && before[id].status !== "completed") next.add(id);
      }
      for (const id of next) if (!sessionRuntimeById[id]) next.delete(id);
      return next.size === existing.size && [...next].every(id => existing.has(id)) ? existing : next;
    });
  }, [sessionRuntimeById, currentSessionId, currentView]);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    fetchActivity(signal).then(result => {
      if (!signal.aborted) {
        setSnapshot(result.sessions);
        setFailed(false);
      }
    }).catch(() => {
      if (!signal.aborted) setFailed(true);
    }).finally(() => {
      if (!signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [revision, scheduledRevision, open]);
  const groups = useMemo(() => buildActivity(snapshot, sessions, sessionRuntimeById),
    [snapshot, sessions, sessionRuntimeById]);
  return { groups, loading, failed, refresh, unread };
}

const BATCHABLE_STREAM_EVENTS = new Set([
  'assistant:delta',
  'assistant:reasoning_delta',
]);
const STREAM_BATCH_INTERVAL_MS = 40;
const STREAM_BOUNDARY_EVENTS = new Set([
  'assistant:start',
  'assistant:response',
  'submit:done',
]);
const AFTER_REASONING_EVENTS = new Set([
  'assistant:delta',
  'assistant:response',
  'assistant:tool_call_delta',
  'tool:start',
]);
const IMMEDIATE_INTERACTION_EVENTS = new Set([
  'approval:request',
  'user-input:request',
]);

export function createStreamEventBatcher({
  handleEvent,
  schedule = (callback) => setTimeout(callback, STREAM_BATCH_INTERVAL_MS),
  cancel = (id) => clearTimeout(id),
  waitForReasoningPaint,
} = {}) {
  if (typeof handleEvent !== 'function') throw new TypeError('handleEvent must be a function');
  let queued = [];
  let scheduledId = null;
  const firstDeltasBySession = new Map();
  const pendingReasoning = new Set();
  let waitingForPaint = null;

  // Materialize chunk-accumulated deltas into the single `text` property
  // consumers read, restoring the original event shape before delivery.
  const deliver = (events) => {
    for (const event of events) {
      if (Array.isArray(event.chunks)) {
        event.text = event.chunks.join('');
        delete event.chunks;
      }
      handleEvent(event);
    }
  };

  const flushDeltas = () => {
    if (scheduledId !== null) {
      cancel(scheduledId);
      scheduledId = null;
    }
    const events = queued;
    queued = [];
    deliver(events);
  };

  const scheduleFlush = () => {
    if (scheduledId !== null) return;
    scheduledId = schedule(() => {
      scheduledId = null;
      const events = queued;
      queued = [];
      deliver(events);
    });
  };

  function push(event, allowPaintWait = true) {
    if (waitingForPaint) {
      if (!IMMEDIATE_INTERACTION_EVENTS.has(event?.type)) {
        waitingForPaint.events.push(event);
        return;
      }
      flush();
    }

    if (waitForReasoningPaint && AFTER_REASONING_EVENTS.has(event?.type) && pendingReasoning.delete(event.sessionId) && allowPaintWait) {
      flushDeltas();
      const batch = { events: [event], cancel: null };
      waitingForPaint = batch;
      batch.cancel = waitForReasoningPaint(event.sessionId, () => {
        if (waitingForPaint !== batch) return;
        waitingForPaint = null;
        for (const queuedEvent of batch.events) push(queuedEvent);
      });
      return;
    }
    if (!BATCHABLE_STREAM_EVENTS.has(event?.type)) {
      flushDeltas();
      if (STREAM_BOUNDARY_EVENTS.has(event?.type)) {
        firstDeltasBySession.delete(event.sessionId);
        pendingReasoning.delete(event.sessionId);
      }
      handleEvent(event);
      return;
    }
    if (waitForReasoningPaint && event.type === 'assistant:reasoning_delta') {
      pendingReasoning.add(event.sessionId);
    }
    const firstDeltas = firstDeltasBySession.get(event.sessionId);
    if (firstDeltas?.get(event.type) !== event.messageId || !firstDeltas?.has(event.type)) {
      const seen = firstDeltas || new Map();
      seen.set(event.type, event.messageId);
      firstDeltasBySession.set(event.sessionId, seen);
      flushDeltas();
      handleEvent(event);
      return;
    }
    const previous = queued.at(-1);
    if (
      previous?.type === event.type
      && previous.sessionId === event.sessionId
      && previous.messageId === event.messageId
    ) {
      // Accumulate chunks instead of concatenating the whole string per
      // delta (avoids O(n^2) full-string copies while streaming).
      previous.chunks.push(event.text || '');
    } else {
      queued.push({ ...event, chunks: [event.text || ''] });
    }
    scheduleFlush();
  }

  function flush() {
    const batch = waitingForPaint;
    waitingForPaint = null;
    batch?.cancel?.();
    for (const event of batch?.events || []) push(event, false);
    flushDeltas();
  }

  return {
    push: (event) => push(event),
    flush,
    dispose({ flush: shouldFlush = true } = {}) {
      if (shouldFlush) {
        flush();
      } else {
        waitingForPaint?.cancel?.();
        waitingForPaint = null;
        if (scheduledId !== null) cancel(scheduledId);
        scheduledId = null;
        queued = [];
      }
      firstDeltasBySession.clear();
      pendingReasoning.clear();
    },
  };
}

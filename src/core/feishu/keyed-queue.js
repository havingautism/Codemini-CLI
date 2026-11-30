/**
 * Serial per key, concurrent across keys, with a global cap on running jobs.
 * Jobs are `async (signal) => any`. Only the message pipeline goes through
 * here; card clicks and control commands never wait on it.
 */
export function createKeyedQueue({ maxConcurrency = 2 } = {}) {
  const lanes = new Map(); // key -> { pending: [], running: job|null }
  const waiting = []; // keys whose next job waits for a global slot
  let runningCount = 0;

  const lane = (key) => {
    if (!lanes.has(key)) lanes.set(key, { pending: [], running: null });
    return lanes.get(key);
  };

  const pump = () => {
    while (runningCount < maxConcurrency && waiting.length) {
      const key = waiting.shift();
      const current = lanes.get(key);
      if (!current || current.running || !current.pending.length) continue;
      start(key, current);
    }
  };

  const schedule = (key) => {
    const current = lanes.get(key);
    if (!current || current.running || !current.pending.length || waiting.includes(key)) return;
    waiting.push(key);
    pump();
  };

  const start = (key, current) => {
    const job = current.pending.shift();
    const controller = new AbortController();
    current.running = { ...job, controller };
    runningCount += 1;
    Promise.resolve()
      .then(() => job.task(controller.signal))
      .then(job.resolve, job.reject)
      .finally(() => {
        runningCount -= 1;
        current.running = null;
        if (!current.pending.length) lanes.delete(key);
        else schedule(key);
        pump();
      });
  };

  return {
    /** Resolves with the job's result once it has run. */
    enqueue(key, task, meta = {}) {
      return new Promise((resolve, reject) => {
        lane(key).pending.push({ task, meta, resolve, reject });
        schedule(key);
      });
    },
    /** Abort the running job for key. Returns true when one was running. */
    abort(key, reason = 'stopped') {
      const running = lanes.get(key)?.running;
      if (!running) return false;
      running.controller.abort(reason);
      return true;
    },
    /** Drop queued (not yet started) jobs; each resolves with `value`. */
    clear(key, value = { skipped: true }) {
      const current = lanes.get(key);
      if (!current) return 0;
      const dropped = current.pending.splice(0);
      for (const job of dropped) job.resolve(value);
      const index = waiting.indexOf(key);
      if (index >= 0 && !current.running) waiting.splice(index, 1);
      if (!current.running) lanes.delete(key);
      return dropped.length;
    },
    status(key) {
      const current = lanes.get(key);
      return { running: Boolean(current?.running), queued: current?.pending.length || 0, meta: current?.running?.meta || null };
    },
    get runningCount() { return runningCount; },
    keys: () => [...lanes.keys()],
  };
}

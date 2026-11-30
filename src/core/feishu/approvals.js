import { randomUUID } from 'node:crypto';

export const APPROVAL_ACTION_KIND = 'codemini_approval';
const DECISIONS = {
  once: { approved: true, reply: 'once' },
  always: { approved: true, always: true, reply: 'always' },
  reject: { approved: false, reply: 'reject' },
};

/**
 * Pending tool approvals, resolved by card clicks, text fallbacks, a timeout
 * or a stop. Resolution never goes through the per-key message queue, which is
 * what keeps a run that waits on approval from deadlocking its own chat.
 */
export function createApprovalBroker({ timeoutMs = 600000, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const pending = new Map(); // approvalId -> entry

  const settle = (entry, decision, by = '') => {
    if (!pending.has(entry.id)) return false;
    pending.delete(entry.id);
    clearTimer(entry.timer);
    entry.resolve({ ...decision, by });
    return true;
  };

  return {
    /**
     * Register an approval. `onCreate(entry)` sends the card; if it throws the
     * request is denied. Resolves with an agent-loop decision object plus
     * `outcome` (once/always/reject/timeout/stopped/unsent).
     */
    request({ key, requesterId = '', allowedOperators = [], summary = {} }, onCreate) {
      const id = randomUUID();
      let resolve;
      const promise = new Promise((done) => { resolve = done; });
      const entry = { id, key, requesterId, allowedOperators, summary, resolve, timer: null, createdAt: Date.now() };
      pending.set(id, entry);
      entry.timer = setTimer(() => settle(entry, { approved: false, reason: 'Approval timed out.', outcome: 'timeout' }), timeoutMs);
      Promise.resolve()
        .then(() => onCreate?.(entry))
        .catch((error) => settle(entry, { approved: false, reason: `Could not ask for approval: ${error?.message || error}`, outcome: 'unsent' }));
      return { id, promise };
    },
    /** Returns {ok, code?, entry?}. Only known operators may decide. */
    decide(approvalId, decision, operatorId = '') {
      const entry = pending.get(String(approvalId || ''));
      if (!entry) return { ok: false, code: 'NO_PENDING_APPROVAL' };
      if (!DECISIONS[decision]) return { ok: false, code: 'BAD_DECISION' };
      const allowed = operatorId && (operatorId === entry.requesterId || entry.allowedOperators.includes(operatorId));
      if (!allowed) return { ok: false, code: 'NOT_ALLOWED', entry };
      const reason = decision === 'reject' ? 'Rejected in Feishu.' : '';
      settle(entry, { ...DECISIONS[decision], ...(reason ? { reason } : {}), outcome: decision }, operatorId);
      return { ok: true, entry };
    },
    /** Deny everything pending for a key (or all keys). */
    cancel(key = null, outcome = 'stopped') {
      let count = 0;
      for (const entry of [...pending.values()]) {
        if (key !== null && entry.key !== key) continue;
        if (settle(entry, { approved: false, reason: 'Run stopped before approval.', outcome })) count += 1;
      }
      return count;
    },
    pendingFor(key) {
      return [...pending.values()].filter((entry) => entry.key === key);
    },
    get size() { return pending.size; },
  };
}

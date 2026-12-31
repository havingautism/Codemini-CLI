import { resolveProfileConfig } from '../model-profiles.js';
import { createChatRuntime } from '../chat-runtime.js';
import { buildDefaultSystemPrompt } from '../default-system-prompt.js';

/**
 * Runs chat turns for Feishu sessions, the same unattended pattern as
 * scheduled-worker.js. The config copy is local: never setExecutionMode here,
 * which would change the user's interactive sessions.
 *
 * A runtime stays warm for `keepAliveMs` after a turn, so follow-ups skip
 * startup and background work such as title generation can finish.
 */
export function createRuntimeRunner({ baseConfig, feishu, createRuntime = createChatRuntime, keepAliveMs = 300000 }) {
  const config = resolveProfileConfig({
    ...baseConfig,
    execution: { ...baseConfig.execution, mode: feishu.mode, approval_mode: feishu.approval_mode },
  });
  const warm = new Map(); // session id -> { runtime, timer, approval }

  const release = async (sessionId) => {
    const entry = warm.get(sessionId);
    if (!entry) return;
    warm.delete(sessionId);
    clearTimeout(entry.timer);
    await entry.runtime.dispose().catch(() => {});
  };

  const acquire = async (session, sessionAllowStore) => {
    const existing = warm.get(session.id);
    if (existing) {
      clearTimeout(existing.timer);
      return existing;
    }
    const root = session.projectDir;
    const entry = { runtime: null, timer: null, approval: null };
    entry.runtime = await createRuntime({
      session, config, model: config.model?.name, workspaceRoot: root,
      systemPrompt: await buildDefaultSystemPrompt(config, { workspaceRoot: root }),
      // Indirection so each turn can bring its own approval handler.
      requestToolApproval: (request) => entry.approval?.(request) ?? { approved: false, reason: 'No approver for this turn.' },
      sessionAllowStore,
    });
    // Nobody can answer a structured question from chat mid-run; the model
    // is told so and can ask in its reply instead.
    entry.runtime.setRequestUserInput(async () => ({
      status: 'cancelled',
      answers: {},
      error: 'No one can fill a form in this Feishu chat. Ask the question in your reply.',
    }));
    warm.set(session.id, entry);
    return entry;
  };

  return {
    config,
    async run({ session, text, modelTextPrefix, modelText, modelImages, requestToolApproval, sessionAllowStore, signal, onEvent }) {
      if (signal?.aborted) return { type: 'assistant', text: '', aborted: true };
      const entry = await acquire(session, sessionAllowStore);
      entry.approval = requestToolApproval;
      const abort = () => entry.runtime.abort({ continueInPlace: true });
      signal?.addEventListener('abort', abort, { once: true });
      try {
        if (signal?.aborted) return { type: 'assistant', text: '', aborted: true };
        const result = await entry.runtime.submitMessage({
          text,
          ...(modelTextPrefix ? { modelTextPrefix } : {}),
          ...(modelText ? { modelText } : {}),
          ...(modelImages?.length ? { modelImages } : {}),
          abortSignal: signal,
        }, onEvent);
        return { type: result?.type || 'assistant', text: String(result?.text || ''), aborted: Boolean(result?.aborted || signal?.aborted) };
      } catch (error) {
        await release(session.id);
        throw error;
      } finally {
        signal?.removeEventListener('abort', abort);
        entry.approval = null;
        if (warm.get(session.id) === entry) {
          entry.timer = setTimeout(() => { release(session.id); }, keepAliveMs);
          entry.timer.unref?.();
        }
      }
    },
    release,
    async close() {
      await Promise.all([...warm.keys()].map(release));
    },
  };
}

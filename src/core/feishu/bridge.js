import { createSession, loadSession, saveSession } from '../session-store.js';
import * as defaultStore from './store.js';
import { feishuSessionKey } from './config.js';
import { createKeyedQueue } from './keyed-queue.js';
import { createApprovalBroker, APPROVAL_ACTION_KIND } from './approvals.js';
import { chunkText, buildApprovalCard, buildResolvedApprovalCard, OUTCOME_TEXT } from './output.js';

const HOUR = 3600 * 1000;
const defaultSessions = { create: createSession, load: loadSession, save: saveSession };

const HELP = [
  '可用指令：',
  '`/new` 开新会话（旧会话保留，可在 Web 里查看）',
  '`/stop` 停止当前任务并清空排队',
  '`/status` 查看会话状态',
  '`/y` `/always` `/n` 文本方式审批（卡片不可用时）',
  '其余 `/xxx` 按 Codemini 命令或 skill 处理。',
].join('\n');

/** Short carry-over for an idle-rotated session: the last compaction summary, else the recent tail. */
export function buildCarrySummary(session, maxChars = 3000) {
  const view = Array.isArray(session?.compact?.view) ? session.compact.view : [];
  const summary = [...view].reverse().find((message) => message?.compaction?.kind === 'summary' && typeof message.content === 'string');
  if (summary) {
    return summary.content.replace(/<\/?conversation-checkpoint>/g, '').trim().slice(0, maxChars);
  }
  const lines = (Array.isArray(session?.messages) ? session.messages : [])
    .filter((message) => (message?.role === 'user' || message?.role === 'assistant') && typeof message.content === 'string' && message.content.trim())
    .slice(-6)
    .map((message) => `${message.role === 'user' ? '用户' : '助手'}：${message.content.trim().replace(/\s+/g, ' ').slice(0, 400)}`);
  return lines.join('\n').slice(-maxChars);
}

const parseControl = (text) => {
  const match = /^\/(new|reset|stop|status|help|y|yes|n|no|always)(?:\s+(\S+))?\s*$/i.exec(text.trim());
  if (!match) return null;
  const name = match[1].toLowerCase();
  const alias = { reset: 'new', yes: 'y', no: 'n' };
  return { name: alias[name] || name, arg: match[2] || '' };
};

/**
 * Feishu <-> Codemini bridge. Inbound handlers return immediately: messages go
 * to a per-key serial queue, while control commands and card clicks are
 * handled inline so they can always reach a run that is waiting on approval.
 */
export function createFeishuBridge({
  transport,
  feishu,
  runner,
  sessions = defaultSessions,
  store = defaultStore,
  now = Date.now,
  log = console,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  // false for one-shot runs: nobody can click a card, so escalations are denied at once.
  interactiveApprovals = true,
}) {
  const queue = createKeyedQueue({ maxConcurrency: feishu.max_concurrency });
  const broker = createApprovalBroker({ timeoutMs: feishu.approval_timeout_s * 1000, setTimer, clearTimer });
  const allowStores = new Map(); // session id -> "always allow" rules, memory only
  const inflight = new Set();
  let stopping = false;

  const sendChains = new Map(); // chat id -> tail promise, keeps chunk and progress order
  const send = (target, text) => {
    const previous = sendChains.get(target.chatId) || Promise.resolve();
    const next = previous.then(async () => {
      for (const chunk of chunkText(text, feishu.max_message_chars)) {
        try {
          await transport.sendText({ chatId: target.chatId, text: chunk, replyTo: target.replyTo, inThread: target.inThread });
        } catch (error) {
          log.error?.(`[feishu] sendText failed: ${error?.message || error}`);
          return;
        }
      }
    });
    sendChains.set(target.chatId, next);
    next.finally(() => { if (sendChains.get(target.chatId) === next) sendChains.delete(target.chatId); });
    return next;
  };

  const isAuthorized = (message) => feishu.allow_users.includes(message.senderId)
    || (message.chatType === 'group' && feishu.allow_chats.includes(message.chatId));

  const operatorsFor = () => (feishu.approvers.length ? feishu.approvers : feishu.allow_users);

  const newSessionFor = async (key, chatId) => {
    const session = await sessions.create(feishu.project_dir);
    session.mode = feishu.mode;
    await sessions.save(session);
    store.saveFeishuBinding({ key, sessionId: session.id, projectDir: session.projectDir || feishu.project_dir, chatId }, now());
    return session;
  };

  /** Current session for a key, rotating after the idle window. Returns { session, carry }. */
  const resolveSession = async (key, chatId) => {
    const binding = store.getFeishuBinding(key);
    if (!binding) return { session: await newSessionFor(key, chatId), carry: '' };
    let previous = null;
    try { previous = await sessions.load(binding.sessionId); } catch { previous = null; }
    const idle = now() - Date.parse(binding.lastActiveAt) > feishu.idle_reset_hours * HOUR;
    if (previous && !idle) {
      store.touchFeishuBinding(key, now());
      return { session: previous, carry: '' };
    }
    const session = await newSessionFor(key, chatId);
    return { session, carry: previous ? buildCarrySummary(previous) : '', rotatedFrom: previous?.id || '' };
  };

  const askApproval = async ({ key, target, requesterId, request, signal }) => {
    if (signal?.aborted) return { approved: false, reason: 'Run stopped.' };
    if (!interactiveApprovals) {
      const label = request?.arguments?.command || request?.name || 'tool';
      await send(target, `${OUTCOME_TEXT.headless}：${String(label).slice(0, 300)}`);
      return { approved: false, reason: 'Needs human approval, which a one-shot run cannot ask for. Use codemini feishu serve for approval cards.', outcome: 'headless' };
    }
    let cardMessageId = '';
    const { id, promise } = broker.request({ key, requesterId, allowedOperators: operatorsFor(), summary: request }, async (entry) => {
      const card = buildApprovalCard({ approvalId: entry.id, request, timeoutS: feishu.approval_timeout_s });
      const sent = await transport.sendCard({ chatId: target.chatId, card, replyTo: target.replyTo, inThread: target.inThread });
      cardMessageId = sent?.messageId || '';
    });
    const onAbort = () => broker.cancel(key);
    signal?.addEventListener('abort', onAbort, { once: true });
    const decision = await promise;
    signal?.removeEventListener('abort', onAbort);
    if (cardMessageId) {
      transport.updateCard({ messageId: cardMessageId, card: buildResolvedApprovalCard({ request, outcome: decision.outcome, by: decision.by }) })
        .catch((error) => log.warn?.(`[feishu] updateCard failed: ${error?.message || error}`));
    } else if (decision.outcome === 'timeout' || decision.outcome === 'unsent') {
      send(target, `${OUTCOME_TEXT[decision.outcome]}（审批 ${id.slice(0, 8)}）`);
    }
    return decision;
  };

  const runJob = async ({ key, message, target, signal }) => {
    if (signal.aborted) return { skipped: true };
    let result;
    let lastSent = '';
    try {
    if (String(message.text || '').trimStart().startsWith('!')) {
      await send(target, '飞书里不能用 ! 直接执行命令。请直接说明要做的事，需要执行的命令会走审批。');
      return { type: 'system', text: 'bang blocked' };
    }
    const { session, carry, rotatedFrom } = await resolveSession(key, message.chatId);
    if (rotatedFrom) await send(target, `已空闲超过 ${feishu.idle_reset_hours} 小时，自动开启新会话${carry ? '，并带上了上次会话的摘要' : ''}。`);
    if (!allowStores.has(session.id)) allowStores.set(session.id, []);
    const speaker = message.chatType === 'group' && message.senderName ? `[${message.senderName}] ` : '';
    const text = carry
      ? `<previous-session-summary>\n${carry}\n</previous-session-summary>\n\n${speaker}${message.text}`
      : `${speaker}${message.text}`;
    const onEvent = (event) => {
      if (!feishu.progress || event?.type !== 'assistant:response') return;
      const progress = String(event.text || '').trim();
      if (progress && event.toolCalls?.length) {
        lastSent = progress;
        send(target, progress);
      }
    };
      result = await runner.run({
        session,
        text,
        signal,
        onEvent,
        sessionAllowStore: allowStores.get(session.id),
        requestToolApproval: (request) => askApproval({ key, target, requesterId: message.senderId, request, signal }),
      });
    } catch (error) {
      if (signal.aborted) {
        await send(target, '⏹ 已停止');
        return { type: 'assistant', text: '', aborted: true };
      }
      await send(target, `❌ 运行出错：${error?.message || error}`);
      return { error };
    } finally {
      store.touchFeishuBinding(key, now());
    }
    const reply = String(result?.text || '').trim();
    if (result?.aborted) await send(target, reply && reply !== lastSent ? `${reply}\n\n⏹ 已停止` : '⏹ 已停止');
    else if (result?.type === 'error') await send(target, `❌ ${reply || '运行失败'}`);
    else if (reply && reply !== lastSent) await send(target, reply);
    else if (!reply) await send(target, '（完成，没有文字回复）');
    return result;
  };

  const statusText = (key) => {
    const binding = store.getFeishuBinding(key);
    const lane = queue.status(key);
    const pending = broker.pendingFor(key);
    return [
      `会话 key：\`${key}\``,
      `Codemini 会话：${binding ? `\`${binding.sessionId}\`` : '（尚未创建）'}`,
      `项目目录：\`${binding?.projectDir || feishu.project_dir}\``,
      `模式：${feishu.mode}，审批：${feishu.approval_mode}`,
      `状态：${lane.running ? '运行中' : '空闲'}，排队 ${lane.queued} 条${pending.length ? `，待审批 ${pending.length} 个` : ''}`,
      binding ? `上次活跃：${binding.lastActiveAt}（空闲 ${feishu.idle_reset_hours} 小时后自动换新会话）` : '',
    ].filter(Boolean).join('\n');
  };

  const handleControl = async (control, { key, message, target }) => {
    switch (control.name) {
      case 'help':
        return send(target, HELP);
      case 'status':
        return send(target, statusText(key));
      case 'stop': {
        const denied = broker.cancel(key);
        const stopped = queue.abort(key);
        const cleared = queue.clear(key);
        return send(target, stopped || cleared || denied
          ? `已停止${stopped ? '当前任务' : ''}${cleared ? `，清掉排队 ${cleared} 条` : ''}${denied ? `，拒绝待审批 ${denied} 个` : ''}。`
          : '当前没有在跑的任务。');
      }
      case 'new': {
        broker.cancel(key);
        queue.abort(key);
        queue.clear(key);
        const session = await newSessionFor(key, message.chatId);
        return send(target, `已开启新会话 \`${session.id}\`。`);
      }
      default: {
        const decision = { y: 'once', always: 'always', n: 'reject' }[control.name];
        const pending = broker.pendingFor(key);
        const entry = control.arg ? pending.find((item) => item.id.startsWith(control.arg)) : pending[0];
        if (!entry) return send(target, '没有待处理的审批。');
        const result = broker.decide(entry.id, decision, message.senderId);
        if (!result.ok) return send(target, result.code === 'NOT_ALLOWED' ? '你没有审批权限。' : '审批已失效。');
        return undefined;
      }
    }
  };

  const track = (promise) => {
    inflight.add(promise);
    promise.finally(() => inflight.delete(promise));
    return promise;
  };

  /** Inbound message handler. Never waits for an agent run. */
  const handleMessage = async (message) => {
    if (stopping || !message || message.senderType === 'bot') return { ignored: 'bot' };
    if (!store.markFeishuMessageSeen(message.messageId, now())) return { ignored: 'duplicate' };
    const text = String(message.text || '').trim();
    if (message.chatType === 'group' && feishu.require_mention && !message.mentionedBot) return { ignored: 'no-mention' };
    const key = feishuSessionKey(message, { threadSessions: feishu.thread_sessions });
    const target = { chatId: message.chatId, replyTo: message.messageId, inThread: key.includes(':thread:') };
    if (!isAuthorized(message)) {
      log.warn?.(`[feishu] unauthorized ${message.senderId} in ${message.chatId}`);
      await send(target, `未授权。请让管理员把你的 open_id \`${message.senderId}\` 加进 feishu.allow_users${message.chatType === 'group' ? `，或把本群 \`${message.chatId}\` 加进 feishu.allow_chats` : ''}。`);
      return { ignored: 'unauthorized' };
    }
    if (!text) return { ignored: 'empty' };
    return dispatch({ key, message: { ...message, text }, target });
  };

  const dispatch = async ({ key, message, target }) => {
    const control = parseControl(message.text);
    if (control) {
      await handleControl(control, { key, message, target });
      return { control: control.name, key };
    }
    if (queue.status(key).running && message.messageId) {
      Promise.resolve(transport.addReaction?.({ messageId: message.messageId, emoji: 'OneSecond' })).catch(() => {});
    }
    const job = queue.enqueue(key, (signal) => runJob({ key, message, target, signal }), { messageId: message.messageId })
      .catch((error) => {
        log.error?.(`[feishu] job failed: ${error?.message || error}`);
        return { error };
      });
    track(job);
    return { queued: true, key, job };
  };

  /** Local entry for `codemini feishu run`: trusted caller, no auth/mention/dedupe. */
  const submitLocal = ({ key, text, chatId = '' }) => {
    const parsed = /^(p2p|group):([^:]+)(?::thread:(.+))?$/.exec(key);
    if (!parsed) throw new Error(`Invalid Feishu key: ${key} (use p2p:<open_id> or group:<chat_id>[:thread:<id>])`);
    const boundChat = store.getFeishuBinding(key)?.chatId || '';
    const resolvedChat = chatId || boundChat || (parsed[1] === 'group' ? parsed[2] : '');
    const message = { messageId: '', chatId: resolvedChat, chatType: parsed[1], senderId: 'local-cli', text: String(text || '').trim() };
    return dispatch({ key, message, target: { chatId: resolvedChat, replyTo: '', inThread: Boolean(parsed[3]) } });
  };

  /** Card button handler. Resolves approvals directly, independent of the queue. */
  const handleCardAction = async (action) => {
    const value = action?.value || {};
    if (value.kind !== APPROVAL_ACTION_KIND) return undefined;
    const result = broker.decide(value.approvalId, value.decision, action.operatorId);
    if (result.ok) return { toast: OUTCOME_TEXT[value.decision] };
    if (result.code === 'NOT_ALLOWED') return { toast: '你没有审批权限' };
    return { toast: '审批已失效' };
  };

  const idle = async () => {
    while (inflight.size || sendChains.size) {
      await Promise.allSettled([...inflight, ...sendChains.values()]);
    }
  };

  return {
    handleMessage,
    handleCardAction,
    submitLocal,
    status: (key) => ({ ...queue.status(key), pendingApprovals: broker.pendingFor(key).length, binding: store.getFeishuBinding(key) }),
    allowStoreFor: (sessionId) => allowStores.get(sessionId) || null,
    async start() {
      await transport.start({ onMessage: handleMessage, onCardAction: handleCardAction });
    },
    /** Wait until every queued job and reply has finished (tests, shutdown). */
    idle,
    async stop({ graceMs = 10000 } = {}) {
      stopping = true;
      broker.cancel(null, 'stopped');
      for (const key of queue.keys()) { queue.clear(key); queue.abort(key); }
      let timer;
      await Promise.race([idle(), new Promise((resolve) => { timer = setTimer(resolve, graceMs); })]);
      clearTimer(timer);
      await runner.close?.().catch(() => {});
      await transport.stop().catch(() => {});
    },
  };
}

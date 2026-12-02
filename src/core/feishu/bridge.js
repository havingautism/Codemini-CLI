import { createSession, loadSession, saveSession } from '../session-store.js';
import * as defaultStore from './store.js';
import { parseFeishuKey } from './config.js';
import { createKeyedQueue } from './keyed-queue.js';
import { chunkText } from './output.js';
import { attachFilesToSubmission } from '../attachments.js';
import { modelSupportsVision } from '../model-vision.js';

const HOUR = 3600 * 1000;
const defaultSessions = { create: createSession, load: loadSession, save: saveSession };

const HELP = [
  '可用指令：',
  '`/new` 开新会话（旧会话保留，可用 `codemini feishu sessions --all` 查看）',
  '`/stop` 停止当前任务并清空排队',
  '`/status` 查看会话状态',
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
  const match = /^\/(new|reset|stop|status|help)\s*$/i.exec(text.trim());
  if (!match) return null;
  const name = match[1].toLowerCase();
  return { name: name === 'reset' ? 'new' : name };
};

const HEADLESS_DENIED = '需要人工审批，一次性运行无法审批，已拒绝';

/**
 * Runs `codemini feishu run` tasks for a caller's own Feishu bot process.
 * Tasks for one key share a persistent session and run in order; control
 * commands (/new, /stop, /status, /help) are handled inline. Nobody can
 * answer an approval from here, so escalated tool calls are denied.
 */
export function createFeishuBridge({
  // Receives each reply chunk ({ chatId, text }); `feishu run` prints it to stdout.
  reply,
  feishu,
  runner,
  sessions = defaultSessions,
  store = defaultStore,
  now = Date.now,
  log = console,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  const queue = createKeyedQueue({ maxConcurrency: feishu.max_concurrency });
  const allowStores = new Map(); // session id -> "always allow" rules, memory only
  const inflight = new Set();

  const sendChains = new Map(); // chat id -> tail promise, keeps chunk and progress order
  const send = (target, text) => {
    const previous = sendChains.get(target.chatId) || Promise.resolve();
    const next = previous.then(async () => {
      for (const chunk of chunkText(text, feishu.max_message_chars)) {
        try {
          await reply({ chatId: target.chatId, text: chunk });
        } catch (error) {
          log.error?.(`[feishu] reply failed: ${error?.message || error}`);
          return;
        }
      }
    });
    sendChains.set(target.chatId, next);
    next.finally(() => { if (sendChains.get(target.chatId) === next) sendChains.delete(target.chatId); });
    return next;
  };

  const newSessionFor = async (key, chatId) => {
    const session = await sessions.create(feishu.project_dir);
    // Mark before anything else can list it: Feishu sessions stay out of the
    // sidebar, TUI history and project lookups (see `codemini feishu sessions --all`).
    store.markFeishuSession({ sessionId: session.id, key }, now());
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

  const askApproval = async ({ target, request, signal }) => {
    if (signal?.aborted) return { approved: false, reason: 'Run stopped.' };
    const label = request?.arguments?.command || request?.name || 'tool';
    await send(target, `${HEADLESS_DENIED}：${String(label).slice(0, 300)}`);
    return { approved: false, reason: 'Needs human approval, which a Feishu one-shot run cannot ask for.', outcome: 'headless' };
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
      // Same path as a Web upload: copied into the session's upload dir (the
      // caller may delete its temp file right after the run), then passed as
      // model_content + model_images on the user message.
      const files = Array.isArray(message.files) ? message.files : [];
      const vision = modelSupportsVision(runner.config);
      const attached = files.length
        ? await attachFilesToSubmission(session.id, text, files, { vision, copy: true })
        : {};
      result = await runner.run({
        session,
        text,
        ...(attached.modelText ? { modelText: attached.modelText } : {}),
        ...(attached.modelImages?.length ? { modelImages: attached.modelImages } : {}),
        signal,
        onEvent,
        sessionAllowStore: allowStores.get(session.id),
        requestToolApproval: (request) => askApproval({ target, request, signal }),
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
    return [
      `会话 key：\`${key}\``,
      `Codemini 会话：${binding ? `\`${binding.sessionId}\`` : '（尚未创建）'}`,
      `项目目录：\`${binding?.projectDir || feishu.project_dir}\``,
      `模式：${feishu.mode}，审批：${feishu.approval_mode}`,
      `状态：${lane.running ? '运行中' : '空闲'}，排队 ${lane.queued} 条`,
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
        const stopped = queue.abort(key);
        const cleared = queue.clear(key);
        return send(target, stopped || cleared
          ? `已停止${stopped ? '当前任务' : ''}${cleared ? `，清掉排队 ${cleared} 条` : ''}。`
          : '当前没有在跑的任务。');
      }
      case 'new': {
        queue.abort(key);
        queue.clear(key);
        const session = await newSessionFor(key, message.chatId);
        return send(target, `已开启新会话 \`${session.id}\`。`);
      }
      default:
        return undefined;
    }
  };

  const track = (promise) => {
    inflight.add(promise);
    promise.finally(() => inflight.delete(promise));
    return promise;
  };

  const dispatch = async ({ key, message, target }) => {
    const control = parseControl(message.text);
    if (control) {
      await handleControl(control, { key, message, target });
      return { control: control.name, key };
    }
    const job = queue.enqueue(key, (signal) => runJob({ key, message, target, signal }))
      .catch((error) => {
        log.error?.(`[feishu] job failed: ${error?.message || error}`);
        return { error };
      });
    track(job);
    return { queued: true, key, job };
  };

  /** Entry for `codemini feishu run`: the caller is trusted, so no auth or dedupe. */
  const submitLocal = ({ key, text, chatId = '', files = [] }) => {
    const parsed = parseFeishuKey(key);
    if (!parsed) throw new Error(`Invalid Feishu key: ${key} (use p2p:<open_id> or group:<chat_id>[:thread:<id>])`);
    const boundChat = store.getFeishuBinding(key)?.chatId || '';
    const resolvedChat = chatId || boundChat || (parsed.kind === 'group' ? parsed.id : '');
    const message = { chatId: resolvedChat, chatType: parsed.kind, senderId: 'local-cli', text: String(text || '').trim(), files };
    return dispatch({ key, message, target: { chatId: resolvedChat } });
  };

  const idle = async () => {
    while (inflight.size || sendChains.size) {
      await Promise.allSettled([...inflight, ...sendChains.values()]);
    }
  };

  return {
    submitLocal,
    status: (key) => ({ ...queue.status(key), binding: store.getFeishuBinding(key) }),
    allowStoreFor: (sessionId) => allowStores.get(sessionId) || null,
    /** Wait until every queued job and reply has finished (tests, shutdown). */
    idle,
    async stop({ graceMs = 10000 } = {}) {
      for (const key of queue.keys()) { queue.clear(key); queue.abort(key); }
      let timer;
      await Promise.race([idle(), new Promise((resolve) => { timer = setTimer(resolve, graceMs); })]);
      clearTimer(timer);
      await runner.close?.().catch(() => {});
    },
  };
}

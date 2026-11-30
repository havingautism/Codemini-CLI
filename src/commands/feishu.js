import { randomUUID } from 'node:crypto';
import { loadConfig } from '../core/config-store.js';
import { normalizeFeishuConfig } from '../core/feishu/config.js';
import { loadFeishuTransport } from '../core/feishu/transport.js';
import { createRuntimeRunner } from '../core/feishu/runner.js';
import { createFeishuBridge } from '../core/feishu/bridge.js';
import {
  acquireFeishuWorker, releaseFeishuWorker, feishuWorkerStatus, listFeishuBindings, deleteFeishuBinding, pruneFeishuSeen,
} from '../core/feishu/store.js';

const USAGE = `Usage:
  codemini feishu serve [--project <dir>] [--approval review|auto]
  codemini feishu run <key> <task...> [--project <dir>] [--approval review|auto] [--post]
  codemini feishu sessions
  codemini feishu reset <key>
Keys: p2p:<open_id> | group:<chat_id>[:thread:<id>]. Settings live under feishu.* in config.`;

function parseFlags(args) {
  const flags = { project: '', approval: '', post: false, rest: [] };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--project') flags.project = args[++index] || '';
    else if (arg === '--approval') flags.approval = String(args[++index] || '').replace('-', '_');
    else if (arg === '--post') flags.post = true;
    else flags.rest.push(arg);
  }
  if (flags.approval && !['review', 'auto', 'full_access'].includes(flags.approval)) throw new Error('--approval must be review, auto or full-access');
  return flags;
}

async function prepare(flags) {
  const config = await loadConfig();
  const raw = { ...(config.feishu || {}), ...(flags.approval ? { approval_mode: flags.approval } : {}) };
  const feishu = normalizeFeishuConfig(raw, { projectDir: flags.project });
  if (raw.approval_mode === 'full_access' && feishu.approval_mode !== 'full_access') {
    console.warn('feishu: full_access needs feishu.allow_full_access=true; using auto.');
  }
  return { config, feishu, runner: createRuntimeRunner({ baseConfig: config, feishu }) };
}

async function serve(flags) {
  const { feishu, runner } = await prepare(flags);
  if (!feishu.allow_users.length && !feishu.allow_chats.length) {
    console.warn('feishu: allow_users and allow_chats are empty, so every sender is refused. Their open_id is shown in the refusal.');
  }
  const owner = randomUUID();
  if (!acquireFeishuWorker(owner, process.pid)) {
    throw new Error(`Another codemini feishu serve is running (pid ${feishuWorkerStatus().pid}).`);
  }
  let bridge;
  const heartbeat = setInterval(() => {
    try { if (!acquireFeishuWorker(owner, process.pid)) shutdown(); pruneFeishuSeen(); } catch { /* retry next beat */ }
  }, 30000);
  let finished;
  const done = new Promise((resolve) => { finished = resolve; });
  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(heartbeat);
    await bridge?.stop().catch(() => {});
    releaseFeishuWorker(owner);
    finished();
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  try {
    const transport = await loadFeishuTransport(feishu);
    bridge = createFeishuBridge({ transport, feishu, runner });
    await bridge.start();
    console.log(`feishu: serving ${feishu.project_dir} (mode ${feishu.mode}, approval ${feishu.approval_mode}). Ctrl-C to stop.`);
  } catch (error) {
    await shutdown();
    throw error;
  }
  await done;
}

async function runOnce(flags) {
  const [key, ...taskWords] = flags.rest;
  const task = taskWords.join(' ').trim();
  if (!key || !task) throw new Error(USAGE);
  if (feishuWorkerStatus().running) {
    throw new Error('codemini feishu serve is running and owns these sessions; send the task in Feishu, or stop serve first.');
  }
  const { feishu, runner } = await prepare(flags);
  const remote = flags.post ? await loadFeishuTransport(feishu) : null;
  // One-shot runs open no long connection, so nobody can click a card:
  // anything the reviewer escalates is denied (interactiveApprovals: false).
  // Every chat reply goes to stdout; diagnostics go to stderr.
  const transport = {
    start: async () => {}, stop: async () => {}, updateCard: async () => {},
    sendCard: async () => { throw new Error('approval cards need codemini feishu serve'); },
    sendText: async (payload) => {
      process.stdout.write(`${payload.text}\n`);
      if (remote && payload.chatId) await remote.sendText(payload);
    },
  };
  const bridge = createFeishuBridge({ transport, feishu, runner, interactiveApprovals: false, log: console });
  // A caller's timeout (SIGTERM) or Ctrl-C stops the turn cleanly, as /stop would.
  const stop = () => { bridge.submitLocal({ key, text: '/stop' }).catch(() => {}); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    const submitted = await bridge.submitLocal({ key, text: task });
    const outcome = await submitted.job;
    await bridge.idle();
    // 0 = finished (including chat commands), 1 = the run failed, 130 = stopped.
    if (outcome?.error || outcome?.type === 'error') process.exitCode = 1;
    else if (outcome?.aborted) process.exitCode = 130;
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
    await bridge.stop({ graceMs: 0 });
  }
}

export async function handleFeishu(args = []) {
  const [sub, ...rest] = args;
  const flags = parseFlags(rest);
  switch (sub) {
    case 'serve': return serve(flags);
    case 'run': return runOnce(flags);
    case 'sessions': return console.log(JSON.stringify({ worker: feishuWorkerStatus(), bindings: listFeishuBindings() }, null, 2));
    case 'reset': {
      if (!flags.rest[0]) throw new Error(USAGE);
      return console.log(deleteFeishuBinding(flags.rest[0]) ? `Unbound ${flags.rest[0]}; the next message starts a new session.` : 'No such key.');
    }
    default:
      console.log(USAGE);
      if (sub && sub !== 'help' && sub !== '--help') process.exitCode = 1;
  }
}

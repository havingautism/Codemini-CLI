import { loadConfig } from '../core/config-store.js';
import { normalizeFeishuConfig, retiredFeishuKeys } from '../core/feishu/config.js';
import { createRuntimeRunner } from '../core/feishu/runner.js';
import { createFeishuBridge } from '../core/feishu/bridge.js';
import { listFeishuBindings, listFeishuSessions, deleteFeishuBinding } from '../core/feishu/store.js';

const USAGE = `Usage:
  codemini feishu run <key> <task...> [--project <dir>] [--approval review|auto]
  codemini feishu sessions [--all]
  codemini feishu reset <key>
Keys: p2p:<open_id> | group:<chat_id>[:thread:<id>]. Settings live under feishu.* in config.
Your own Feishu bot process calls \`run\` and sends the stdout back to the chat; see feishu.md.`;

const REMOVED = '已移除：Codemini 不再内置飞书客户端。请让你自己的飞书机器人进程调用 `codemini feishu run <key> <task>`，并把 stdout 发回会话（见 feishu.md）。';

function parseFlags(args) {
  const flags = { project: '', approval: '', all: false, rest: [] };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--project') flags.project = args[++index] || '';
    else if (arg === '--approval') flags.approval = String(args[++index] || '').replace('-', '_');
    else if (arg === '--all') flags.all = true;
    else if (arg === '--post') throw new Error(`--post ${REMOVED}`);
    else flags.rest.push(arg);
  }
  if (flags.approval && !['review', 'auto', 'full_access'].includes(flags.approval)) throw new Error('--approval must be review, auto or full-access');
  return flags;
}

async function prepare(flags) {
  const config = await loadConfig();
  const raw = { ...(config.feishu || {}), ...(flags.approval ? { approval_mode: flags.approval } : {}) };
  const retired = retiredFeishuKeys(raw);
  if (retired.length) {
    console.warn(`feishu: 这些配置已不再使用，可以从配置里删除：${retired.map((key) => `feishu.${key}`).join(', ')}`);
  }
  const feishu = normalizeFeishuConfig(raw, { projectDir: flags.project });
  if (raw.approval_mode === 'full_access' && feishu.approval_mode !== 'full_access') {
    console.warn('feishu: full_access needs feishu.allow_full_access=true; using auto.');
  }
  return { config, feishu, runner: createRuntimeRunner({ baseConfig: config, feishu }) };
}

async function runOnce(flags) {
  const [key, ...taskWords] = flags.rest;
  const task = taskWords.join(' ').trim();
  if (!key || !task) throw new Error(USAGE);
  const { feishu, runner } = await prepare(flags);
  // Nobody can answer an approval from a one-shot run, so escalations are denied.
  // Every chat reply goes to stdout; diagnostics go to stderr.
  const reply = async ({ text }) => { process.stdout.write(`${text}\n`); };
  const bridge = createFeishuBridge({ reply, feishu, runner, log: console });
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
  if (sub === 'serve') throw new Error(`codemini feishu serve ${REMOVED}`);
  const flags = parseFlags(rest);
  switch (sub) {
    case 'run': return runOnce(flags);
    // Feishu sessions are hidden from the sidebar and TUI history; --all is where to find them.
    case 'sessions': return console.log(JSON.stringify(flags.all
      ? { sessions: listFeishuSessions() }
      : { bindings: listFeishuBindings() }, null, 2));
    case 'reset': {
      if (!flags.rest[0]) throw new Error(USAGE);
      return console.log(deleteFeishuBinding(flags.rest[0]) ? `Unbound ${flags.rest[0]}; the next message starts a new session.` : 'No such key.');
    }
    default:
      console.log(USAGE);
      if (sub && sub !== 'help' && sub !== '--help') process.exitCode = 1;
  }
}

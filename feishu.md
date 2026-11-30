# Codemini 飞书模式使用说明

Codemini 不内置任何飞书 SDK，有两种接法：

1. **推荐：你自己的飞书机器人进程调用 `codemini feishu run`。** 机器人用你自己的 SDK 收发消息；每收到一条消息，就起一个 `codemini feishu run <key> <task>` 子进程，把 stdout 当作回复发回飞书。Codemini 只负责“按 key 维护上下文 + 跑任务”。
2. 可选：`codemini feishu serve`。不填 `feishu.transport` 时用内置 SDK 长连接；填了模块路径就仍走你自己的适配器。设置页的「飞书」可以填 App ID、App Secret、Open API 地址、长连接地址，以及只对飞书生效的跳过证书校验。见文末，详细接口在 [docs/agents/feishu.md](docs/agents/feishu.md)。

下面先讲第 1 种。

---

## 1. 命令

```bash
codemini feishu run <key> <task...> [--project <dir>] [--approval review|auto|full-access] [--post]
codemini feishu sessions          # 打印 key → 会话的映射（JSON）
codemini feishu reset <key>       # 解绑 key，下次消息开新会话
```

最常用的调用：

```bash
codemini feishu run p2p:ou_xxx "帮我看下 src/cli.js 的入口逻辑" --project /srv/repo --approval auto
```

- **不传 `--post` 就不会加载 transport**：没有配置 `feishu.transport` 也能跑；即使配了一个不存在的模块，也不会报错。只有传了 `--post` 才会加载它，用来把输出直接发到飞书。用第 1 种接法时**不要传 `--post`**，回复由你的进程自己发。
- `<task...>` 是剩余的所有参数，用空格拼起来。用 `spawn` 传参数数组时，整段任务文本作为一个参数传即可，不需要做 shell 转义。

## 2. key 格式

| 场景 | key |
|---|---|
| 私聊 | `p2p:<open_id>`（发消息人的 open_id） |
| 群聊 | `group:<chat_id>` |
| 群里按话题分会话（可选） | `group:<chat_id>:thread:<thread_id 或 root_id>` |

key 由你的进程拼好再传进来，`run` 不读 `feishu.thread_sessions`。格式不对时，stderr 输出 `codemini error: Invalid Feishu key ...`，退出码 1。

## 3. 上下文怎么保存

- 第一次见到某个 key，会新建一个 Codemini 会话，把 `key → 会话 id` 存进全局 SQLite（`<配置目录>/codemini.sqlite` 的 `feishu_bindings` 表）。之后同一个 key 都续接这个会话，跨进程、跨重启都有效。这些会话在 Web 和桌面端的会话列表里也能看到。
- **项目目录在建会话时就定了。** `--project`（不传时依次用 `feishu.project_dir`、当前工作目录）只对**新建**的会话生效。已经绑定的 key 会继续用原会话的目录；要换目录，先发 `/new` 或执行 `feishu reset <key>`。
- **空闲 24 小时自动换新会话**（`feishu.idle_reset_hours`，单位小时）：超时后的下一条任务会开一个新会话，并把旧会话的摘要放进这条任务前面的 `<previous-session-summary>` 标签里。摘要优先用旧会话最近一次压缩生成的总结；如果从没压缩过，就取最后 6 条用户和助手的文字消息，每条最多 400 字，总共最多 3000 字。发生换新时，stdout 第一行会先输出：`已空闲超过 24 小时，自动开启新会话，并带上了上次会话的摘要。`（旧会话不删）
- 多人群聊不会自动加发言人前缀，因为 `run` 拿不到发送人。需要的话，自己在任务文本前面加上 `[张三] `。

## 4. 把指令当任务文本发

`<task>` 如果正好是下面这些指令，就不会调模型，直接处理：

| 任务文本 | 效果（一次性运行下） |
|---|---|
| `/new` 或 `/reset` | 给这个 key 绑一个新会话，不带旧摘要。输出 `已开启新会话 \`<id>\`。` |
| `/status` | 输出 key、会话 id、项目目录、模式、审批模式、上次活跃时间。注意“运行中/排队”只反映**当前这个进程**，所以一次性运行下永远显示 `空闲，排队 0 条`。 |
| `/help` | 列出指令 |
| `/stop` | 只能停**本进程**里的任务，一次性运行下会输出 `当前没有在跑的任务。`。要停另一个正在跑的 `run`，给那个子进程发 SIGTERM（见第 7 节）。 |
| `/y` `/n` `/always` | 一次性运行下不会有待审批项，会输出 `没有待处理的审批。` |

其他以 `/` 开头的文本照常交给 Codemini，可以是 Codemini 命令或 skill，例如 `/某skill 参数`。

## 5. 调用方必须按 key 串行

`run` **没有跨进程锁**。同一个 key 同时起两个 `run`，两个进程会读写同一个会话，历史可能会互相覆盖。所以你的机器人进程要保证**同一个 key 同一时间只跑一个**；不同 key 可以并行。

另外，如果本机正在跑 `codemini feishu serve`，`run` 会直接拒绝（stderr 输出 `codemini error: codemini feishu serve is running and owns these sessions...`，退出码 1）。

## 6. 审批：一次性运行没有人能点卡片

- 默认审批模式是 `feishu.approval_mode`，没配时为 `auto`。`--approval` 可以覆盖。
- `auto` 下：
  - 被规则直接放行的命令不弹审批，例如 `ls`、`git status`、`npm test` 这类检查和常规命令，以 `src/core/permission/defaults.js` 为准。
  - 规则判定为 ask 的 shell、edit、delete、webfetch 操作交给 LLM 评审：**低、中风险并且建议 allow，就自动执行**。
  - **高风险、建议 deny、评审失败或超时**的，会退回人工审批；一次性运行里没人能审批，所以**直接拒绝**。stdout 会输出一行 `需要人工审批，一次性运行无法审批，已拒绝：<命令>`，模型也会收到拒绝结果，然后照常给出回复。
  - 离开沙箱、在工作区外改文件，也算人工审批，同样会被拒绝。
  - 被规则硬性禁止的命令（比如 `git push`、`sudo`，在当前环境下 Bash 里的 `rm`、`chmod` 也被策略拦了）根本不会进入审批。
- `review`：每条 shell 命令和每次编辑都要人工审批，所以一次性运行里它们**全部被拒绝**，基本只能读代码。
- `full-access`：除非配置了 `feishu.allow_full_access: true`，否则 stderr 打一行警告，然后按 `auto` 执行。
- 一次性运行里不存在“始终允许”。

## 7. 输出与退出码

**stdout**：本该发进飞书的所有文字，每段后面跟一个换行，按下面的顺序：
1. 可能先有一行空闲换新提示（第 3 节）。
2. **进度文字**：模型在调用工具的同时写的说明，写一段输出一段。`feishu.progress: false` 可以关掉，关掉后只剩最终回复。
3. 审批被拒的提示行（第 6 节）。
4. **最终回复**：如果和最后一段进度文字完全相同，就不重复输出；没有文字时输出 `（完成，没有文字回复）`。
5. 超过 `feishu.max_message_chars`（默认 4000，最小 500）的长回复，会尽量在换行处切成几段输出。代码块被切开时，会在段尾补上 ```，在下一段开头重新打开，所以 stdout 拼起来和原文可能差几行围栏。

**stderr**：诊断信息，不要当回复发出去。比如 CLI 错误 `codemini error: ...`，还有 `[session-title] generation failed; using fallback: ...`：一次性运行结束得快，后台生成会话标题会被中断，于是用默认标题，这不影响结果。

**退出码**：

| 退出码 | 含义 | stdout |
|---|---|---|
| 0 | 任务完成。指令类任务、有命令被审批拒绝但任务本身跑完了，也是 0 | 回复内容 |
| 1 | 模型或运行出错 | `❌ 运行出错：<错误>` 或 `❌ <错误>` |
| 1 | 参数或 key 错误、缺少任务文本、serve 正在运行、`--post` 时 transport 加载失败 | 空；错误信息在 stderr，以 `codemini error:` 开头 |
| 130 | 收到 SIGTERM 或 SIGINT，任务被停下 | `已停止当前任务。` 和 `⏹ 已停止` |

停止时会正常保存会话，下次同一个 key 还能接着用。

## 8. 会话管理

```bash
codemini feishu sessions        # 输出缩进格式的 JSON，下面为节选
# {"worker":{"running":false},"bindings":[{"key":"p2p:ou_x","sessionId":"...","projectDir":"/srv/repo",
#   "chatId":"","lastActiveAt":"...","createdAt":"...","updatedAt":"..."}]}

codemini feishu reset p2p:ou_x
# Unbound p2p:ou_x; the next message starts a new session.   （key 不存在时输出 No such key.）
```

`reset` 只删映射，不删会话本身。

## 9. 配置文件

所有设置都在全局 `config.json` 的 `feishu` 段。设置了环境变量 `CODEMINI_GLOBAL_DIR` 时，配置在 `$CODEMINI_GLOBAL_DIR/config.json`；否则：

| 系统 | 路径 |
|---|---|
| Windows | `%APPDATA%\codemini-global\config.json` |
| macOS | `~/Library/Preferences/codemini-global/config.json` |
| Linux | `$XDG_CONFIG_HOME/codemini-global/config.json`，没设时为 `~/.config/codemini-global/config.json` |

可以直接改文件，也可以用 `codemini config set`（会自动把 `true`、`false`、数字和 JSON 数组解析成对应类型）：

```bash
codemini config set feishu.progress false
codemini config set feishu.idle_reset_hours 12
```

和 `run` 相关的键：

| 键 | 默认 | 说明 |
|---|---|---|
| `feishu.project_dir` | 当前工作目录 | 新会话的项目目录；`--project` 优先 |
| `feishu.mode` | `code` | 只作用于飞书会话的执行模式，不影响你的全局模式 |
| `feishu.approval_mode` | `auto` | `review`、`auto`；`full_access` 需要配合下一项 |
| `feishu.allow_full_access` | `false` | |
| `feishu.idle_reset_hours` | `24` | |
| `feishu.progress` | `true` | 是否输出进度文字 |
| `feishu.max_message_chars` | `4000` | 长回复切段的长度 |
| `feishu.transport`、`feishu.transport_options` | — | 只有 `--post` 或 `serve` 才会用到 |

`allow_users`、`allow_chats`、`require_mention`、`approvers`、`approval_timeout_s`、`max_concurrency`、`thread_sessions` 只对 `serve` 生效，`run` 不检查。**谁能触发任务由你的机器人进程自己把关。**

模型、网关和 API key 用的是 Codemini 的常规配置（`model.*`、`gateway.*`），和桌面端、Web 端是同一份。

## 10. 最小示例（Node，`child_process.spawn` + 按 key 串行）

```js
// feishu-bot-bridge.mjs：在你自己的飞书 SDK 进程里使用
import { spawn } from 'node:child_process';

const PROJECT = '/srv/repo';
const TIMEOUT_MS = 30 * 60 * 1000;
const tails = new Map(); // key -> 这个 key 上一个任务的 Promise

function runCodemini(key, task) {
  return new Promise((resolve) => {
    const child = spawn('codemini', ['feishu', 'run', key, task, '--project', PROJECT, '--approval', 'auto'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: process.platform === 'win32', // Windows 上 codemini 是 .cmd 包装
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (d) => { stdout += d; });
    child.stderr.setEncoding('utf8').on('data', (d) => { stderr += d; });
    const timer = setTimeout(() => child.kill('SIGTERM'), TIMEOUT_MS); // 超时：Codemini 会停下并保存会话，退出码 130
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, reply: stdout.trim(), stderr: stderr.trim() });
    });
  });
}

/** 同一个 key 排队一个接一个执行，不同 key 并行。 */
export function enqueue(key, task) {
  const previous = tails.get(key) || Promise.resolve();
  const next = previous.catch(() => {}).then(() => runCodemini(key, task));
  tails.set(key, next);
  next.finally(() => { if (tails.get(key) === next) tails.delete(key); });
  return next;
}

// 在你的 SDK 收消息回调里（伪代码，字段名按你的 SDK 改）：
// sdk.onMessage(async (msg) => {
//   const key = msg.chatType === 'p2p' ? `p2p:${msg.senderOpenId}` : `group:${msg.chatId}`;
//   const { code, reply, stderr } = await enqueue(key, msg.text);
//   if (code === 0 || code === 130) await sdk.reply(msg.messageId, reply || '（无输出）');
//   else await sdk.reply(msg.messageId, reply || `执行失败：${stderr.split('\n').at(-1)}`);
// });
```

注意：
- 飞书要求事件在 3 秒内 ACK。收消息的回调里先 ACK 或立即返回，再异步 `await enqueue(...)`，不要让 SDK 等任务跑完。
- 去重（同一个 `message_id` 推两次）也由你的进程负责，`run` 不做去重。
- Windows 上 `spawn('codemini', …)` 需要 `shell: true` 才能找到 `codemini.cmd`。这时参数会经过 cmd 解析，任务文本里有 `"`、`&` 等字符时要自己转义，或者改用 `spawn(process.execPath, ['<全局 npm 目录>/codemini-cli/bin/coder.js', 'feishu', 'run', ...])`，就不用经过 shell。

---

## 11. 可选：`codemini feishu serve` + transport 适配器

如果希望 Codemini 自己常驻在线、收消息、发**审批卡片**（允许一次 / 始终允许 / 拒绝），可以写一个 transport 适配器模块，包装你的 SDK，然后：

```bash
codemini config set feishu.transport /path/to/my-feishu-transport.mjs
codemini config set feishu.allow_users '["ou_xxx"]'
codemini feishu serve --project /srv/repo
```

和 `run` 相比，`serve` 多出这些能力：
- 进程内按 key 串行排队；
- 真正可用的 `/stop`；
- 高风险命令弹卡片审批，“始终允许”只在这个飞书会话里有效，不落盘；
- 白名单和群聊 @ 要求；
- 群聊发言人前缀；
- 卡片点击不经过消息队列，所以等审批的任务不会把自己的聊天卡死。

适配器接口、卡片格式和注意事项见 [docs/agents/feishu.md](docs/agents/feishu.md)。`serve` 在跑时，`run` 会拒绝执行。

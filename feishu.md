# Codemini 飞书模式使用说明

Codemini 不内置任何飞书 SDK，也不自己连飞书。接法只有一种：**你自己的飞书机器人进程调用 `codemini feishu run`。** 机器人用你自己的 SDK 收发消息；每收到一条消息，就起一个 `codemini feishu run <key> <task>` 子进程，把 stdout 当作回复发回飞书。Codemini 只负责“按 key 维护上下文 + 跑任务”。

从旧版本升级：`codemini feishu serve`、`run --post`、内置 SDK 和设置页里的「飞书」页都已移除（见第 11 节）。

---

## 1. 命令

```bash
codemini feishu run <key> [--project <dir>] [--approval review|auto|full-access] [--output ndjson]
                         [--image <路径>]... [--file <路径>]... [--stdin | --cancel-on-stdin] -- <task...>
codemini feishu sessions          # 打印 key → 当前会话的映射（JSON）
codemini feishu sessions --all    # 列出所有飞书会话，包括轮换掉的旧会话
codemini feishu reset <key>       # 解绑 key，下次消息开新会话
```

最常用的调用：

```bash
codemini feishu run p2p:ou_xxx "帮我看下 src/cli.js 的入口逻辑" --project /srv/repo --approval auto
```

- `run` 不连飞书，也不发消息：回复全部写到 stdout，由你的进程自己发。
- `<task...>` 是剩余的所有参数，用空格拼起来。用 `spawn` 传参数数组时，整段任务文本作为一个参数传即可，不需要做 shell 转义。
- 图片和文件用 `--image` / `--file` 传本地文件路径，可以各传多个（见第 10.1 节）。不要把 base64 或 data URL 拼进参数。
- `--stdin`：任务文本从 stdin 读，适合很长的文本。不能和 `--cancel-on-stdin` 同时用。

## 2. key 格式

| 场景 | key |
|---|---|
| 私聊 | `p2p:<open_id>`（发消息人的 open_id） |
| 群聊 | `group:<chat_id>` |
| 群里按话题分会话（可选） | `group:<chat_id>:thread:<thread_id 或 root_id>` |

key 由你的进程拼好再传进来。格式不对时，stderr 输出 `codemini error: Invalid Feishu key ...`，退出码 1。

## 3. 上下文怎么保存

- 第一次见到某个 key，会新建一个 Codemini 会话，把 `key → 会话 id` 存进全局 SQLite（`<配置目录>/codemini.sqlite` 的 `feishu_bindings` 表）。之后同一个 key 都续接这个会话，跨进程、跨重启都有效。
- 飞书会话不会出现在 Web / 桌面端侧边栏、TUI 的历史会话列表里，打开项目时也不会被当成「最近会话」自动选中，后台记忆整理也不读它们。要找它们用 `codemini feishu sessions --all`（见第 8 节）。会话 id 记在全局 SQLite 的 `feishu_sessions` 表里；升级后第一次打开数据库时，会把 `feishu_bindings` 里现有的会话补记进去。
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

其他以 `/` 开头的文本照常交给 Codemini，可以是 Codemini 命令或 skill，例如 `/某skill 参数`。

## 5. 调用方必须按 key 串行

`run` **没有跨进程锁**。同一个 key 同时起两个 `run`，两个进程会读写同一个会话，历史可能会互相覆盖。所以你的机器人进程要保证**同一个 key 同一时间只跑一个**；不同 key 可以并行。

## 6. 审批：一次性运行没有人能点卡片

- 默认审批模式是 `feishu.approval_mode`，没配时为 `auto`。`--approval` 可以覆盖。
- `auto` 下：
  - 被规则直接放行的命令不弹审批，例如 `ls`、`git status`、`npm test` 这类检查和常规命令，以 `src/core/permission/defaults.js` 为准。
  - 规则判定为 ask 的 shell、edit、delete、webfetch 操作交给 LLM 评审：**低、中风险并且建议 allow，就自动执行**。
  - **高风险、建议 deny、评审失败或超时**的，会退回人工审批；一次性运行里没人能审批，所以**直接拒绝**。stdout 会输出一行 `需要人工审批，一次性运行无法审批，已拒绝：<命令>`，模型也会收到拒绝结果，然后照常给出回复。
  - 离开沙箱、在工作区外改文件，也算人工审批，同样会被拒绝。
  - 被规则硬性禁止的命令（比如 `git push`、`sudo`，在当前环境下 Bash 里的 `rm`、`chmod` 也被策略拦了）根本不会进入审批。
- `review`：规则允许的操作直接运行，规则要求确认的操作在一次性运行里会被拒绝。
- `full-access`：跳过规则要求的确认，拒绝规则和沙箱边界仍然生效。除非配置了 `feishu.allow_full_access: true`，否则 stderr 打一行警告，然后按 `auto` 执行。

外部 SDK 可以用 `--` 分隔选项和正文，把整条飞书消息作为后面的一个参数。打开 `--output ndjson` 后，每一行都是一个包含 `type: "reply"` 和 `text` 的 JSON 对象。SDK 按 UTF-8 读取完整行后逐条发送，正文里的换行在 JSON 字符串内。

打开 `--cancel-on-stdin` 后，SDK 可向正在运行的子进程 stdin 写入 `stop\n`，等待该进程退出后再推进同一会话队列。Windows 上可直接启动 Node 和 `bin/coder.js`，使用管道传入停止指令。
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
| 1 | 参数或 key 错误、缺少任务文本、传了已移除的 `--post` | 空；错误信息在 stderr，以 `codemini error:` 开头 |
| 130 | 收到 SIGTERM 或 SIGINT，任务被停下 | `已停止当前任务。` 和 `⏹ 已停止` |

停止时会正常保存会话，下次同一个 key 还能接着用。

## 8. 会话管理

```bash
codemini feishu sessions        # 输出缩进格式的 JSON，下面为节选
# {"bindings":[{"key":"p2p:ou_x","sessionId":"...","projectDir":"/srv/repo",
#   "chatId":"","lastActiveAt":"...","createdAt":"...","updatedAt":"..."}]}

codemini feishu reset p2p:ou_x
# Unbound p2p:ou_x; the next message starts a new session.   （key 不存在时输出 No such key.）
```

```bash
codemini feishu sessions --all  # 所有飞书会话，最近更新的在前，下面为节选
# {"sessions":[{"sessionId":"...","key":"p2p:ou_x","title":"...","projectDir":"/srv/repo",
#   "messageCount":12,"current":true,"createdAt":"...","updatedAt":"..."}]}
```

`current` 为 `true` 表示这个 key 现在还绑在这个会话上；`false` 是空闲轮换或 `/new` 换下来的旧会话。

`reset` 只删映射，不删会话本身；会话仍然算飞书会话，不会回到侧边栏。

升级前就已经被轮换掉的旧会话，`feishu_bindings` 里没有记录，所以补记不到，仍会留在侧边栏，可以在侧边栏里手动删除。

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

**谁能触发任务由你的机器人进程自己把关**，`run` 不做白名单检查。

模型、网关和 API key 用的是 Codemini 的常规配置（`model.*`、`gateway.*`），和桌面端、Web 端是同一份。

## 10. 最小示例（Node，`child_process.spawn` + 按 key 串行）

```js
// feishu-bot-bridge.mjs：在你自己的飞书 SDK 进程里使用
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

const PROJECT = '/srv/repo';
const CODEMINI_ENTRY = '/path/to/codemini-cli/bin/coder.js';
const TIMEOUT_MS = 30 * 60 * 1000;
const tails = new Map(); // key -> 这个 key 上一个任务的 Promise

function runCodemini(key, task) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [
      CODEMINI_ENTRY, 'feishu', 'run', key, '--project', PROJECT,
      '--output', 'ndjson', '--cancel-on-stdin', '--', task,
    ], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const replies = [];
    let stderr = '';
    let failure;
    const lines = createInterface({ input: child.stdout, terminal: false });
    lines.on('line', (line) => {
      try {
        const event = JSON.parse(line);
        if (event.type === 'reply') replies.push(event.text);
      } catch (error) {
        failure ||= error;
      }
    });
    child.stderr.setEncoding('utf8').on('data', (d) => { stderr += d; });
    child.stdin.on('error', (error) => {
      if (error.code !== 'EPIPE') failure ||= error;
    });
    const timer = setTimeout(() => child.stdin.end('stop\n'), TIMEOUT_MS);
    child.once('error', (error) => { failure ||= error; });
    child.once('close', (code) => {
      clearTimeout(timer);
      lines.close();
      if (failure) reject(failure);
      else resolve({ code, replies, stderr: stderr.trim() });
    });
  });
}

/** 同一个 key 排队一个接一个执行，不同 key 并行。 */
export function enqueue(key, task) {
  const previous = tails.get(key) || Promise.resolve();
  const next = previous.catch(() => {}).then(() => runCodemini(key, task));
  tails.set(key, next);
  const clear = () => { if (tails.get(key) === next) tails.delete(key); };
  void next.then(clear, clear);
  return next;
}

// 在你的 SDK 收消息回调里（伪代码，字段名按你的 SDK 改）：
// sdk.onMessage(async (msg) => {
//   const key = msg.chatType === 'p2p' ? `p2p:${msg.senderOpenId}` : `group:${msg.chatId}`;
//   const { code, replies, stderr } = await enqueue(key, msg.text);
//   if (code !== 0 && code !== 130) {
//     console.error(stderr, ...replies);
//     await sdk.reply(msg.messageId, '执行失败，请查看服务日志。');
//     return;
//   }
//   for (const reply of replies.length ? replies : ['（无输出）']) {
//     await sdk.reply(msg.messageId, reply);
//   }
// });
```

注意：
- 飞书要求事件在 3 秒内 ACK。收消息的回调里先 ACK 或立即返回，再异步 `await enqueue(...)`，不要让 SDK 等任务跑完。
- 去重（同一个 `message_id` 推两次）也由你的进程负责，`run` 不做去重。
- 在 Windows 上将 `CODEMINI_ENTRY` 指向实际安装的 `bin/coder.js`。直接启动 Node 可以把消息内容原样传成一个参数。


## 10.1 图片和文件

`run` 收图片和文件，走的是和 Web 端粘贴 / 上传**同一套**逻辑（`src/core/attachments.js`）：类型和大小检查、文本提取、图片压缩、以及写进会话历史的方式都一样。

```bash
codemini feishu run p2p:ou_x --image /tmp/a.png --image /tmp/b.jpg --file /tmp/需求.docx --file /tmp/log.txt -- "看下这几张截图和日志"
```

- `--image <路径>`：PNG、JPEG、WebP、GIF。扩展名要是这几种之一，实际格式按文件内容判断（扩展名写错也能用）；内容不是有效图片时报错。
- `--file <路径>`：图片、PDF / Word / PowerPoint / Excel（提取文字），或 UTF-8 文本和代码文件（原样放进上下文）。文字最多 80,000 字，超出截断并注明。其它二进制文件（zip、exe 等）直接报错。
- 两个参数都可以重复，合计最多 8 个，每个最多 20 MB。路径相对当前工作目录。
- 只有附件、没有文字时，任务文本默认为「请查看附件。」。
- **文件会被复制**到 `<配置目录>/web-ui-uploads/<会话 id>/`，所以 `run` 结束后可以马上删掉你的临时文件，之后的对话里模型仍能用工具读到副本。
- 图片压到最长边 1568 像素的 WebP，作为图片输入交给模型，并存进会话历史。后续轮次原样重放，前缀不变，缓存照常命中。
- 路径不存在、类型不支持、超过大小，或者传的是 data URL：stderr 输出 `codemini error: --image xxx: ...`，退出码 1，不会调模型。
- **模型不支持看图时**：和 Web 端一样，默认认为模型能看图，图片照常发。网关后面是纯文本模型时，在配置里设 `"model": { "vision": false }`：图片不再作为图片输入发出去，只把文件路径写进上下文，并在 stderr 打一行 `feishu: 模型 xxx 不支持看图，N 张图片只以文件路径交给模型……`，退出码仍然是 0。（实测 `api.deepseek.com` 的 `deepseek-chat` 目前能看图。）

飞书消息里的图片和文件要先用飞书接口下载到临时文件：「获取消息中的资源文件」`GET /open-apis/im/v1/messages/{message_id}/resources/{file_key}?type=image|file`（[官方文档](https://open.feishu.cn/document/server-docs/im-v1/message/get-2)，Bearer 用 `tenant_access_token`，单个资源最大 100 MB）。图片消息的 `content` 里是 `image_key`，文件消息里是 `file_key` 和 `file_name`。

```js
// attachments.mjs：下载 → 执行 → 清理。execFile 传参数数组，不经过 shell。
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const CODEMINI = process.env.CODEMINI_ENTRY || 'codemini';

async function downloadResource(token, messageId, fileKey, type, fileName) {
  const url = `https://open.feishu.cn/open-apis/im/v1/messages/${messageId}/resources/${fileKey}?type=${type}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`飞书资源下载失败：${res.status}`);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'feishu-'));
  // 图片消息没有文件名：按 Content-Type 补扩展名（codemini 按扩展名分类，再按内容校验格式）。
  const imageExt = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' };
  const ext = type === 'image' ? (imageExt[(res.headers.get('content-type') || '').split(';')[0]] || '.png') : '';
  const file = path.join(dir, path.basename(fileName || `${fileKey}${ext}`));
  await fs.writeFile(file, Buffer.from(await res.arrayBuffer()));
  return file;
}

/** resources: [{ messageId, key, type: 'image' | 'file', name }] */
export async function runWithAttachments({ key, text, resources = [], token }) {
  const files = [];
  try {
    const args = ['feishu', 'run', key];
    for (const item of resources) {
      const file = await downloadResource(token, item.messageId, item.key, item.type, item.name);
      files.push(file);
      args.push(item.type === 'image' ? '--image' : '--file', file);
    }
    args.push('--', text || '');
    return await new Promise((resolve) => {
      const isJs = CODEMINI.endsWith('.js');
      execFile(isJs ? process.execPath : CODEMINI, isJs ? [CODEMINI, ...args] : args,
        { timeout: 30 * 60 * 1000, maxBuffer: 16 * 1024 * 1024 },
        (error, stdout, stderr) => resolve({ code: error ? (error.code ?? 1) : 0, stdout, stderr }));
    });
  } finally {
    // codemini 已经把文件复制进会话目录，这里可以直接删临时文件。
    await Promise.all(files.map((file) => fs.rm(path.dirname(file), { recursive: true, force: true })));
  }
}
```

和第 10 节一样，同一个 key 仍然要串行调用（把 `runWithAttachments` 放进 `enqueue`）。

---

## 11. 从旧版本升级

- `codemini feishu serve` 和 `run --post` 已移除。调用它们会在 stderr 输出 `codemini error: ... 已移除：...`，退出码 1。
- 内置飞书 SDK（`@larksuiteoapi/node-sdk`）已移除，设置页里不再有「飞书」页。
- 下面这些旧配置不再使用：`feishu.transport`、`transport_options`、`app_id`、`app_secret`、`domain`、`ws_url`、`insecure_tls`、`allow_users`、`allow_chats`、`approvers`、`require_mention`、`thread_sessions`、`approval_timeout_s`。配置里还有它们时，`run` 每次会在 stderr 打一行 `feishu: 这些配置已不再使用，可以从配置里删除：...`，然后照常执行。Codemini 不会替你删配置（`app_secret` 是明文，建议自己删掉）。

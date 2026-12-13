<p align="center">
  <a href="https://github.com/havingautism/Codemini-CLI"><img src="./codemini-web/codemini_logo.png" alt="Codemini logo" width="160" /></a>
</p>

<h1 align="center">Codemini CLI</h1>

<p align="center">
  An extremely restrained coding + tasks CLI.<br />
  Every platform. Every terminal. Minimal by design.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/codemini-cli"><img alt="npm version" src="https://img.shields.io/npm/v/codemini-cli?style=flat-square&logo=npm"></a>
  <a href="https://nodejs.org"><img alt="node version" src="https://img.shields.io/badge/node-%3E%3D22.19.0-339933?style=flat-square&logo=nodedotjs&logoColor=white"></a>
  <a href="./LICENSE"><img alt="license" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square"></a>
  <a href="#terminal-tui--web-ui"><img alt="web ui included" src="https://img.shields.io/badge/Web_UI-included-7c3aed?style=flat-square"></a>
  <a href="#quick-start"><img alt="quick start" src="https://img.shields.io/badge/quick_start-5_commands-0ea5e9?style=flat-square"></a>
</p>

<p align="center">
  <a href="#english">English</a> ·
  <a href="#简体中文">简体中文</a> ·
  <a href="#download">Download</a> ·
  <a href="#terminal-tui--web-ui">Web UI</a> ·
  <a href="./OPERATIONS.md">Operator Guide</a> ·
  <a href="./deployment.md">Deployment</a>
</p>

## Download

**下载**

Desktop installers for **v0.10.1**. The desktop app bundles its own runtime, so these installs do not need Node.js. The npm CLI (`npm install -g codemini-cli`) is separate and still needs Node.js 22.19 or newer.

Buttons below point at the `v0.10.1` GitHub Release assets. They start working when that release is published. The asset names are stable: `Codemini-Setup-<version>-win-<arch>.exe` and `Codemini-<version>-mac-<arch>.dmg`.

桌面安装包对应 **v0.10.1**。安装包自带运行时，不需要另外安装 Node.js。npm CLI（`npm install -g codemini-cli`）是另一条安装路径，仍然需要 Node.js 22.19 或更高版本。

下面的按钮指向 `v0.10.1` 的 GitHub Release 附件，发布之后即可下载。文件名保持为 `Codemini-Setup-<version>-win-<arch>.exe` 和 `Codemini-<version>-mac-<arch>.dmg`。

| OS / 系统 | Requirements / 环境 | Download / 下载 |
| --- | --- | --- |
| Windows | Windows 10 or later, 64-bit<br>Windows 10 或更高版本，64 位 | <a href="https://github.com/havingautism/Codemini-CLI/releases/download/v0.10.1/Codemini-Setup-0.10.1-win-x64.exe"><img alt="Setup x64" src="https://img.shields.io/badge/Setup-x64-0078D4?style=for-the-badge&logo=windows&logoColor=white"></a> |
| Windows | Windows 11 on ARM<br>Windows 11 ARM64 | <a href="https://github.com/havingautism/Codemini-CLI/releases/download/v0.10.1/Codemini-Setup-0.10.1-win-arm64.exe"><img alt="Setup ARM64" src="https://img.shields.io/badge/Setup-ARM64-0078D4?style=for-the-badge&logo=windows&logoColor=white"></a> |
| macOS | Apple Silicon, macOS 13 Ventura or later<br>Apple 芯片，macOS 13 Ventura 或更高版本 | <a href="https://github.com/havingautism/Codemini-CLI/releases/download/v0.10.1/Codemini-0.10.1-mac-arm64.dmg"><img alt="DMG Apple Silicon" src="https://img.shields.io/badge/DMG-Apple_Silicon-000000?style=for-the-badge&logo=apple&logoColor=white"></a> |
| macOS | Intel x64, macOS 13 Ventura or later<br>Intel 芯片，macOS 13 Ventura 或更高版本 | <a href="https://github.com/havingautism/Codemini-CLI/releases/download/v0.10.1/Codemini-0.10.1-mac-x64.dmg"><img alt="DMG Intel x64" src="https://img.shields.io/badge/DMG-Intel_x64-000000?style=for-the-badge&logo=apple&logoColor=white"></a> |

Unsigned builds: Windows SmartScreen and macOS Gatekeeper warn until signing certificates are added. Details are in [DESKTOP.md](./DESKTOP.md). All releases: [github.com/havingautism/Codemini-CLI/releases](https://github.com/havingautism/Codemini-CLI/releases).

未签名构建在补上证书之前，Windows SmartScreen 和 macOS Gatekeeper 会提示风险。说明见 [DESKTOP.md](./DESKTOP.md)。全部发布页：[Releases](https://github.com/havingautism/Codemini-CLI/releases)。

---

## English

### What is Codemini?

Codemini is a **coding + tasks CLI** for Windows, macOS, and Linux. It talks to OpenAI-compatible and Anthropic APIs, and keeps sessions, project state, skills, memories, and indexes on your machine. Model requests go only to the provider you configure.

It can refactor a codebase, drive a Git workflow, run a multi-step pipeline, research a technical question, or process local files.

Codemini provides two interfaces powered by the same runtime:

- A terminal TUI for keyboard-first work.
- A browser Web UI for sessions, files, diffs, terminals, research, skills, hooks, and settings.

### Design

Codemini keeps the prompt small instead of making every feature part of every turn.

- **Managed context.** Compaction, prompt preflight, and tool-result spill keep long sessions usable.
- **Lazy-loaded skills.** The model sees a compact skill index. Skill instructions enter the conversation when a skill is invoked, selected, or configured to run on every turn.
- **Project-aware retrieval.** Symbols, AST structure, dependencies, and the project graph locate evidence before large files are read.
- **Proportional approvals.** Read-only work can proceed while risky actions remain visible and reviewable.
- **Local persistence.** Sessions, memory, indexes, and checkpoints live on your machine.
- **Provider choice.** Use an OpenAI-compatible or Anthropic endpoint; configure a separate fast model when useful.

### Quick Start

Requires Node.js 22.19 or newer.

```bash
npm install -g codemini-cli

codemini config set gateway.base_url http://127.0.0.1:8000/v1
codemini config set gateway.api_key your_api_key
codemini config set model.name your_model_name

codemini doctor
codemini
```

Start the Web UI instead:

```bash
codemini --web
```

Or choose a project and port explicitly:

```bash
codemini web --project . --port 3456
codemini --web --host 0.0.0.0 --no-open
codemini --web --host 0.0.0.0 --allowed-host box.local --allowed-host app.example.com
```

### Beyond Code: Automated Tasks

`codemini run` turns a natural-language request into a one-off local workflow.

```bash
# Interactive session
codemini "Summarize the recent Git history and update CHANGELOG.md"

# One-off task
codemini run "Find stale dependencies and explain the upgrade risks"

# Role-constrained harness
codemini run --harness reviewer "Review the current changes"

# Sequential pipeline
codemini run --pipeline "Run tests, fix failures, and summarize the result"
```

| Command | Purpose |
| --- | --- |
| `codemini` / `codemini chat` | Start an interactive terminal session. |
| `codemini run <task>` | Run a one-off task. |
| `codemini run --approval auto <task>` | Run unattended with model review for eligible operations. An operation requiring human input returns a blocker. |
| `codemini run --harness <role> <task>` | Run with a specific harness role. |
| `codemini run --pipeline <task>` | Run a staged workflow with artifact passing. |
| `codemini --web` / `codemini web` | Start the local Web UI. |
| `codemini skill ...` | List, install, inspect, enable, disable, or reindex skills. |
| `codemini config ...` | Read or update configuration. |
| `codemini doctor` | Check the local runtime and configured provider. |

### Features

| What | Why it matters |
| --- | --- |
| **Project Intelligence** | File and symbol indexing, Tree-sitter AST queries, dependency graphs, and project knowledge graphs. |
| **Structured Tool Runtime** | Validated tool schemas, deferred tools, parallel calls, plans, todos, subagents, and background tasks. |
| **OS sandbox** | Host confinement on every platform: Seatbelt on macOS, Landlock or bubblewrap on Linux, and Windows Sandbox (`srt-win`) with PowerShell. No container image. |
| **Approvals & Checkpoints** | Risk-aware approvals, file-change previews, Git-aware workflows, and checkpoints for non-Git projects. |
| **Terminal TUI** | Interactive chat, streaming tool output, markdown rendering, and command shortcuts. |
| **Web UI** | Concurrent sessions, file browsing, diffs, real PTY terminals, syntax-highlighted code, research, and configuration. |
| **Deep Research** | Parallel scouts, evidence collection, artifacts, research library, Scrapbook, and resource library. |
| **Skills, Hooks & MCP** | Reusable workflows, Claude-compatible hooks, hook profiles, and external MCP servers. |
| **Memory & Self-Evolution** | Capture, Dream, and Reflect turn useful work into curated memory and reusable skills. |
| **Souls** | Change expression and tone without changing execution policy. |
| **Local Persistence** | Durable sessions, project state, indexes, usage data, and recovery metadata. |
| **Provider Flexibility** | OpenAI-compatible and Anthropic providers, model-level reasoning controls, and an optional fast model. |

### Sandbox & Shell Behavior

When the sandbox is enabled, Codemini runs commands on the host under OS confinement. macOS uses Seatbelt. Linux requires `bwrap` and `socat` to enforce the default network policy and can use the npm Landlock launcher for filesystem confinement when network access is allowed. Windows uses the bundled `srt-win` helper from `@anthropic-ai/sandbox-runtime`. Nothing pulls a container image.

- Windows sandboxed commands use a system-wide PowerShell 7 installation when available, and Windows PowerShell otherwise.
- macOS and Linux keep the configured host shell.
- Network access is denied unless `sandbox.network` is `allow-all` or a command is approved with network access.
- The host project is the writable workspace in `workspace-write` mode. Two global app dirs stay writable too — `sessions` (transcripts, tool results) and `web-ui-uploads` (attachments) — under `%APPDATA%\codemini-global` on Windows, `~/Library/Preferences/codemini-global` on macOS, and `$XDG_CONFIG_HOME/codemini-global` (default `~/.config`) on Linux. Config, skills and memory stay read-only.
- Windows sandbox setup uses `npx @anthropic-ai/sandbox-runtime windows-install`. When the configured sandbox is unavailable, shell commands are blocked.

When the sandbox is explicitly disabled:

| Host | Shell |
| --- | --- |
| Windows | Native PowerShell and the original host tools |
| macOS / Linux | Native Bash and the original host tools |

Available modes:

```bash
codemini config set sandbox.mode read-only
codemini config set sandbox.mode workspace-write
codemini config set sandbox.mode danger-full-access
codemini config set sandbox.enabled false
codemini config set sandbox.backend auto
```

Review requests a human decision when required. Auto Review asks a model when supported and uses a human decision when the result is unavailable or uncertain. No review (`full_access` in existing configuration) keeps the active sandbox and network settings. By default, operations requiring human confirmation are blocked in No review.

In **Settings → Policy**, **Allow all commands in No review mode** (`policy.no_review_allow_all_commands`, off by default) skips built-in agent shell restrictions, including the confirmation for installing dependencies. With the sandbox off, commands run with your account's permissions. **Blocked shell commands** (`policy.shell_denies`) adds one deny pattern per line in all three modes. For example, `git push *` matches pushes with or without arguments. Clearing this list preserves separate permission rules. Command matching does not isolate processes or restrict what a script can do.

### Skills, Hooks & MCP

Skills are reusable, reviewable workflows. Codemini keeps lightweight routing metadata in global, coding, and daily indexes, then loads the complete skill only when needed.

```bash
codemini skill list
codemini skill install <source>
codemini skill inspect <name>
codemini skill enable <name>
codemini skill disable <name>
codemini skill reindex
```

Skills can be always active, selected by the agent, or invoked manually. Claude-compatible hooks and Hook Profiles can observe or gate lifecycle events, while MCP connects external tools without hard-coding them into the core runtime.

### Terminal TUI & Web UI

The terminal and browser use the same session engine.

```bash
codemini
codemini --web
```

The Web UI includes concurrent sessions, file browsing and previews, Git changes, a real PTY terminal, syntax-highlighted code, Deep Research, Scrapbook, resource management, skills, hooks, MCP, Souls, memories, and settings.

Useful Web UI flags include `--port`, `--project`, `--session`, `--model`, `--no-open`, `--host`, and `--allowed-host`. The server binds `127.0.0.1` by default. On a trusted network, pass `--host 0.0.0.0` (or just `--host`) to accept connections from other machines, then open a printed Network login URL. If you reach the UI through a domain, `.local` name, or reverse proxy, add `--allowed-host box.local` (repeatable or comma-separated; or set `CODEMINI_WEB_ALLOWED_HOSTS`). The Web UI is token-protected; anyone who has the token and can reach the port can run shell commands and edit files.

### Memory, Reflect & Dream

| Command | Purpose |
| --- | --- |
| `/dream` | Run the memory worker's Dream stages now: reconcile duplicates and conflicts, promote and demote facts. |
| `/reflect` | Convert a successful workflow into a reviewable skill. |
| `/compact` | Compress the current conversation context. |

TUI slash commands include `/coding`, `/daily`, `/tools`, `/history`, and `/help`. The Web UI also exposes memory actions (Dream, Compact, Capture, Reflect) in the input bar; Capture saves a fact straight into the SQLite memory, and a Memory panel that lists, searches and deletes facts.

The SQLite memory engine has no inbox: session review writes facts straight to the database. Reflect turns a repeatable workflow into an explicit tool that can be inspected and reused.

### Project Index & Graph

Codemini incrementally indexes project files and symbols. Tree-sitter-based parsing supports precise AST and symbol queries, while dependency and knowledge graphs connect callers, files, and architectural areas and support change-impact queries before edits.

### Deep Research

Deep Research coordinates focused scouts, collects evidence, and produces reviewable artifacts. The Web UI adds a Research library, Scrapbook, and resource library so sources and findings remain attached to the task instead of disappearing into chat history.

### Data Paths

| Scope | Path |
| --- | --- |
| Project state | `<project>/.codemini/` |
| Windows global state | `%APPDATA%\codemini-global\` |
| macOS global state | `~/Library/Preferences/codemini-global/` |
| Linux with XDG | `$XDG_CONFIG_HOME/codemini-global/` |
| Linux fallback | `~/.config/codemini-global/` |

Set `CODEMINI_GLOBAL_DIR` to override the global base directory.

### Optional Accelerators

`codemini doctor` detects optional local accelerators such as `fff-mcp` and falls back to built-in search when they are unavailable. `search.fff_command` may name a PATH program or an absolute executable outside the workspace; relative and workspace paths are rejected.

For JavaScript-heavy web pages, install Chrome or Edge. `web_fetch` uses that browser through `playwright-core` and does not download Chromium. Set `browser.executable_path` when the browser is not on the default path. An existing full Playwright Chromium install is used only when Chrome and Edge are missing.

### Development

```bash
npm install
npm test
npm start
```

Build the bundled Web UI:

```bash
npm run build:web
```

### Documentation

- [Operator Guide](./OPERATIONS.md)
- [Deployment Guide](./deployment.md)
- [Desktop app](./DESKTOP.md)
- [Desktop downloads](#download)
- [Releases](https://github.com/havingautism/Codemini-CLI/releases)

### License

[MIT](./LICENSE)

---

## 简体中文

### Codemini 是什么？

Codemini 是一款**coding + tasks CLI**，支持 Windows、macOS 和 Linux，兼容 OpenAI-compatible 与 Anthropic API。会话、项目状态、Skills、Memory 与索引都保存在本机，只有模型请求会发送到你配置的服务商。

它可以重构代码、驱动 Git 工作流、运行多步骤流水线、研究技术问题，也可以处理本地文件。

Codemini 提供两个共享同一运行时的界面：

- 适合键盘操作的终端 TUI。
- 用于会话、文件、diff、终端、研究、Skills、Hooks 和设置的浏览器 Web UI。

### 设计

Codemini 不会让每项功能都进入每次提示词，而是保持提示词精简。

- **上下文可控。** 压缩、prompt preflight 与工具结果落盘让长会话保持可用。
- **Skills 懒加载。** 模型先看到精简的技能索引。手动调用、模型选中或配置为每轮启用时，技能正文才进入对话。
- **按证据理解项目。** 符号、AST、依赖关系与项目图帮助 Agent 先定位，再读取必要文件。
- **审批与风险匹配。** 只读工作可以继续，危险操作保持可见、可审阅。
- **本地持久化。** 会话、记忆、索引和 checkpoint 留在本机。
- **模型自由。** 可使用 OpenAI-compatible 或 Anthropic 接口，也可以单独配置 fast model。

### 快速开始

需要 Node.js 22.19 或更高版本。

```bash
npm install -g codemini-cli

codemini config set gateway.base_url http://127.0.0.1:8000/v1
codemini config set gateway.api_key 你的_API_Key
codemini config set model.name 你的模型名称

codemini doctor
codemini
```

启动 Web UI：

```bash
codemini --web
```

也可以明确指定项目和端口：

```bash
codemini web --project . --port 3456
codemini --web --host 0.0.0.0 --no-open
codemini --web --host 0.0.0.0 --allowed-host box.local --allowed-host app.example.com
```

### 不止写代码：自动化任务

`codemini run` 可以把自然语言请求变成一次性本地工作流。

```bash
# 交互式会话
codemini "总结最近的 Git 历史并更新 CHANGELOG.md"

# 一次性任务
codemini run "查找过期依赖并说明升级风险"

# 指定 Harness 角色
codemini run --harness reviewer "审查当前改动"

# 分阶段流水线
codemini run --pipeline "运行测试、修复失败并总结结果"
```

| 命令 | 用途 |
| --- | --- |
| `codemini` / `codemini chat` | 启动交互式终端会话。 |
| `codemini run <task>` | 执行一次性任务。 |
| `codemini run --harness <role> <task>` | 使用指定 Harness 角色执行任务。 |
| `codemini run --pipeline <task>` | 执行带产物传递的分阶段工作流。 |
| `codemini --web` / `codemini web` | 启动本地 Web UI。 |
| `codemini skill ...` | 查看、安装、检查、启用、禁用或重建 Skills 索引。 |
| `codemini config ...` | 读取或更新配置。 |
| `codemini doctor` | 检查本地运行时与模型服务。 |

### 功能速览

| 功能 | 说明 |
| --- | --- |
| **项目智能** | 文件与符号索引、Tree-sitter AST 查询、依赖图与项目知识图。 |
| **结构化工具运行时** | 工具 schema 校验、延迟工具、并行调用、计划、Todo、子 Agent 与后台任务。 |
| **系统沙箱** | 三端都在宿主上隔离，不拉容器镜像：macOS 用 Seatbelt，Linux 用 Landlock 或 bubblewrap，Windows 用 `srt-win` 跑 PowerShell。 |
| **审批与 Checkpoint** | 风险审批、文件变更预览、Git 工作流与非 Git 项目的 checkpoint。 |
| **终端 TUI** | 交互式聊天、流式工具输出、Markdown 渲染与命令快捷方式。 |
| **Web UI** | 并发会话、文件浏览、diff、真实 PTY 终端、代码语法高亮、研究与配置。 |
| **Deep Research** | 并行 scouts、证据收集、artifact、研究库、Scrapbook 与资源库。 |
| **Skills、Hooks 与 MCP** | 可复用工作流、Claude-compatible Hooks、Hook Profiles 与外部 MCP 服务。 |
| **Memory 与自我进化** | Capture、Dream 和 Reflect 将工作沉淀为记忆与可复用 Skills。 |
| **Souls** | 只改变表达风格，不改变执行策略。 |
| **本地持久化** | 持久会话、项目状态、索引、用量与恢复元数据。 |
| **模型接入** | OpenAI-compatible 与 Anthropic provider、reasoning 控制和可选 fast model。 |

### 沙箱与 Shell 行为

开启沙箱后，Codemini 在宿主上做系统级隔离。macOS 使用 Seatbelt。Linux 的默认网络策略依赖 `bwrap` 和 `socat`，允许联网的命令可以使用 npm 提供的 Landlock 限制文件系统访问。Windows 使用 `@anthropic-ai/sandbox-runtime` 自带的 `srt-win`。

- Windows 沙箱命令优先使用系统级安装的 PowerShell 7，其余情况使用系统自带的 Windows PowerShell。
- macOS 与 Linux 沿用配置的宿主 shell。
- 默认拒绝出网。只有 `sandbox.network` 设为 `allow-all`，或单条命令获批网络访问时才放行。
- `workspace-write` 模式下，宿主项目目录是可写工作区。另外两个全局目录也可写——`sessions`（会话记录、工具结果）和 `web-ui-uploads`（附件）——位置分别是 Windows 的 `%APPDATA%\codemini-global`、macOS 的 `~/Library/Preferences/codemini-global`、Linux 的 `$XDG_CONFIG_HOME/codemini-global`（默认 `~/.config`）。配置、技能和记忆目录保持只读。
- Windows 可通过 `npx @anthropic-ai/sandbox-runtime windows-install` 安装沙箱。配置的沙箱不可用时，Shell 命令会被拦截。

明确关闭沙箱后：

| 宿主系统 | Shell |
| --- | --- |
| Windows | 原生 PowerShell 与原版宿主工具 |
| macOS / Linux | 原生 Bash 与原版宿主工具 |

可用模式：

```bash
codemini config set sandbox.mode read-only
codemini config set sandbox.mode workspace-write
codemini config set sandbox.mode danger-full-access
codemini config set sandbox.enabled false
codemini config set sandbox.backend auto
```

「无审阅」模式（`full_access`）跳过模型审阅和人工确认，默认拦截必须人工确认的操作，保留当前沙箱和网络限制。

在 **设置 → 策略** 中打开 **无审阅时允许所有命令**（`policy.no_review_allow_all_commands`，默认关闭）后，助手会跳过内置的 Shell 命令限制，包括安装依赖前的确认。关闭沙箱时，命令会以当前系统用户的权限运行。**禁止的 Shell 命令**（`policy.shell_denies`）对三种审阅模式都生效，每行一条。例如 `git push *` 会拦截不带参数和带参数的推送。清空列表会保留其他权限配置。命令匹配无法隔离进程，也无法限制脚本内部的所有操作。

### Skills、Hooks 与 MCP

Skills 是可复用、可审阅的工作流。Codemini 将轻量路由元数据保存在 global、coding 和 daily 索引中，只在需要时加载完整 Skill。

```bash
codemini skill list
codemini skill install <source>
codemini skill inspect <name>
codemini skill enable <name>
codemini skill disable <name>
codemini skill reindex
```

Skills 可以始终启用、由 Agent 选择或手动调用。Claude-compatible Hooks 与 Hook Profiles 可以观察或拦截生命周期事件，MCP 则用于连接外部工具，而不需要把它们写死在核心运行时中。

### 终端 TUI 与 Web UI

终端与浏览器使用同一套会话引擎。

```bash
codemini
codemini --web
```

Web UI 包含并发会话、文件浏览与预览、Git 变更、真实 PTY 终端、代码语法高亮、Deep Research、Scrapbook、资源管理、Skills、Hooks、MCP、Souls、Memory 与设置。

常用 Web UI 参数包括 `--port`、`--project`、`--session`、`--model`、`--no-open`、`--host` 和 `--allowed-host`。服务器默认绑定 `127.0.0.1`。在可信网络上，传入 `--host 0.0.0.0`（或只写 `--host`）即可让其他电脑访问，然后打开打印出的 Network 登录链接。如果通过域名、`.local` 主机名或反向代理访问，请加上 `--allowed-host box.local`（可重复或逗号分隔；也可设置 `CODEMINI_WEB_ALLOWED_HOSTS`）。Web UI 有登录 token 保护；但持有 token 并能访问该端口的人可以执行 shell 命令并编辑文件。

### Memory、Reflect 与 Dream

| 命令 | 用途 |
| --- | --- |
| `/dream` | 立即运行记忆后台的 Dream 阶段：合并重复与冲突、晋升与降级事实。 |
| `/reflect` | 将成功工作流转化为可审阅的 Skill。 |
| `/compact` | 压缩当前会话上下文。 |

TUI 斜杠命令还包括 `/coding`、`/daily`、`/tools`、`/history` 与 `/help`。Web UI 在输入栏也提供记忆动作（Dream、Compact、Capture、Reflect），并设有可列出、搜索和删除事实的 Memory 面板。

SQLite 记忆引擎没有 Inbox：会话审查会把事实直接写入数据库。Reflect 将可重复的工作流变成可检查、可复用的明确工具。

### 项目索引与项目图

Codemini 会增量索引项目文件与符号。基于 Tree-sitter 的解析提供精确 AST 和符号查询，依赖图与知识图则连接调用方、文件和架构区域，并支持在修改前进行变更影响查询。

### Deep Research

Deep Research 会协调多个聚焦 scout、收集证据并生成可审阅 artifact。Web UI 提供研究库、Scrapbook 与资源库，让来源和结论继续附着在任务上，而不是消失在聊天记录里。

### 数据路径

| 范围 | 路径 |
| --- | --- |
| 项目状态 | `<project>/.codemini/` |
| Windows 全局状态 | `%APPDATA%\codemini-global\` |
| macOS 全局状态 | `~/Library/Preferences/codemini-global/` |
| 启用 XDG 的 Linux | `$XDG_CONFIG_HOME/codemini-global/` |
| Linux 回退路径 | `~/.config/codemini-global/` |

通过 `CODEMINI_GLOBAL_DIR` 可以覆盖全局基础目录。

### 可选增强

`codemini doctor` 会检测 `fff-mcp` 等本地可选加速器；不可用时自动回退到内置搜索。`search.fff_command` 只能是 PATH 中的程序名，或工作区之外的绝对路径；相对路径和工作区内的文件会被拒绝。

需要渲染 JavaScript 重度网页时，安装 Chrome 或 Edge。`web_fetch` 通过 `playwright-core` 使用本机浏览器，安装依赖时不会下载 Chromium。浏览器不在默认路径时设置 `browser.executable_path`。只有找不到 Chrome 和 Edge 时，才会使用已经安装好的完整 Playwright Chromium。

### 开发

```bash
npm install
npm test
npm start
```

构建 Web UI：

```bash
npm run build:web
```

### 文档

- [使用手册](./OPERATIONS.md)
- [部署指南](./deployment.md)
- [桌面应用](./DESKTOP.md)
- [桌面版下载](#download)
- [Token 活动与用量记录](./docs/adr/token-activity.md)
- [Releases](https://github.com/havingautism/Codemini-CLI/releases)

### 许可证

[MIT](./LICENSE)

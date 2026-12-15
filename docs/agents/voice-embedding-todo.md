# 语音输入与记忆向量检索：TODO 计划

状态：计划稿（未开工）。基线：`origin/beta` @49ead74。调研日期：2026-12-15（Asia/Shanghai）。
所有 `file:line` 均指 49ead74 上的位置，开工前先对一下是否漂移。

## 1. 目标与非目标

目标
- 输入框支持语音输入（Web / 桌面版），中文普通话 + 英文为主。
- 记忆系统在现有 FTS5/BM25 之外增加可选的向量召回，混合排序。
- 离线、内网（含 Kylin Linux）可用：权重可手动导入，镜像可配。
- 所有新配置都能在前端设置里改（Bruce 规定）。

非目标
- 不把模型权重打进 npm 主包或桌面安装包。
- 不做唤醒词、说话人分离、TTS。
- v1 不引入 sqlite-vec，不强制本地嵌入。
- TUI 不做语音（Claude Code 的 /voice 走终端麦克风；本期只做 Web/桌面）。

## 2. 结论摘要

- 只把「运行时」放进主包：`sherpa-onnx-node` 作为 optionalDependencies（每平台 +24.5–43MB 安装体积，主包 tarball 基本不变）。
- 权重首次使用时下载到 `~/.codemini/models/`，校验 sha256，支持镜像与离线导入。
- 本地嵌入做成可选包（`@codemini/embed`），按需安装；v1 先走服务商远程 `/embeddings`，向量存 BLOB，JS 暴力余弦。
- 不用 transformers.js 直接进主包：它会同时带 onnxruntime-node 与 onnxruntime-web。

## 3. 依赖选型表

| 组件 | 用途 | 大小 | 许可 | 链接 |
|---|---|---|---|---|
| `sherpa-onnx-node` 2.0.4 | 语音运行时（N-API 插件，内含 onnxruntime） | 平台包解包：win x64/arm64 24.5MB，linux x64 36.2MB，linux arm64 43MB，mac arm64 37MB，mac x64 40.6MB | Apache-2.0 | https://www.npmjs.com/package/sherpa-onnx-node |
| SenseVoice-Small int8（sherpa 转换版 2025-09-09） | 中/英/粤/日/韩 离线识别 | tar 166MB，解开 233MB | FunASR Model License v1.1（须署名并保留模型名；非 OSI） | https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models ；https://github.com/modelscope/FunASR/blob/main/MODEL_LICENSE ；https://huggingface.co/FunAudioLLM/SenseVoiceSmall |
| bge-small-zh-v1.5 q8（Xenova ONNX） | 中文嵌入，512 维 | 23.9MB | MIT | https://huggingface.co/Xenova/bge-small-zh-v1.5 ；https://huggingface.co/BAAI/bge-small-zh-v1.5 |
| `onnxruntime-node` 1.31.1 | 嵌入运行时（可选包内） | 注册表解包 307.6MB（含全平台）；单平台 bin：win x64 66M，win arm64 71M，mac arm64 87M，linux arm64 25M，linux x64 318M（含安装时下载的 CUDA/TensorRT provider） | MIT | https://www.npmjs.com/package/onnxruntime-node |
| `@huggingface/transformers` 4.3.2 | 嵌入推理封装（可选包内） | 注册表解包 9.99MB；linux x64 安装后 735MB（onnxruntime-node 548MB + onnxruntime-web 141MB + sharp 等） | Apache-2.0 | https://www.npmjs.com/package/@huggingface/transformers |
| `sqlite-vec` 0.1.9 | 向量索引（暂缓，P3 评估） | 平台包 0.2–0.3MB | MIT OR Apache-2.0 | https://alexgarcia.xyz/sqlite-vec/js.html |

备选 / 排除
- Qwen3-Embedding-0.6B（Apache-2.0，C-MTEB 66.33）：ONNX int8 613MB，太大，仅作可选高配。 https://huggingface.co/onnx-community/Qwen3-Embedding-0.6B-ONNX
- Moonshine 中文 Base/Tiny：属非商用 Community License，排除。 https://github.com/moonshine-ai/moonshine/blob/main/LICENSE
- whisper.cpp 的 Node 绑定：`smart-whisper`（2024-10 后未更新，安装时 node-gyp 编译）、`nodejs-whisper`（安装时 cmake 编译），内网机不友好，不选。
- 浏览器 Web Speech API：Electron 内报 network error（status/confirmed），不能离线。 https://github.com/electron/electron/issues/46143
- 远程转写：OpenAI 单文件 25MB；whisper-1 / gpt-4o-transcribe 将于 2027-02-26 下线，推荐 `gpt-transcribe`。 https://platform.openai.com/docs/guides/speech-to-text

## 4. 仓库接入点（@49ead74）

- 输入框 textarea：`codemini-web/client/src/components/InputBar.jsx:2068`（仓库内目前没有任何 getUserMedia / MediaRecorder / SpeechRecognition）。
- 附件上传路由（新转写路由可仿照）：`codemini-web/server.js:1307`（`POST /api/attachments`）。
- 前端设置项写法：`codemini-web/client/src/lib/settings-config.js:196`（`memory.enabled` 示例）。
- 配置归一化：`src/core/config-store.js:544`（当前 `delete next.memory.embedding`，P2 要恢复）。
- 桌面版 server 子进程：`desktop/main.cjs:114-116`（`ELECTRON_RUN_AS_NODE=1`，原生模块跑在 Electron 的 Node 里）；窗口 `contextIsolation` + `sandbox:true`：`desktop/main.cjs:148-153`；仓库内没有权限请求处理。
- 打包：`desktop/electron-builder.config.cjs:16`（`asarUnpack`，当前只有 playwright-core、srt-win）、`:20`（`npmRebuild: true`）；`package.json:72`（engines node >=22.19.0）、`:116`（optionalDependencies）。
- 记忆库打开：`src/core/memory/db.js:12`（`new DatabaseSync(filePath)`，未开 `allowExtension`）；旧向量残留清理：`db.js:34-35`。
- FTS 表：`src/core/memory/schema.js:168`（`mem_fts`，`unicode61`）；中文预分词：`src/core/memory-policy.js:60-72`（`segmentSearchText`，`Intl.Segmenter('zh')`）。
- 检索：`src/core/memory/access.js:163`（`search()`，BM25，授权过滤在 LIMIT 之前）。
- Worker job：`src/core/memory/worker.js:310-326`（handlers，`async prepare()` + 同步 `commit()`）、`:641`（按 `job.kind` 派发）。
- 引擎说明：`src/core/memory/index.js:1`（"Lexical retrieval only; no vectors"）；文档：`docs/agents/memory-sqlite.md`。
- 离线安装现状：`deployment.md:208-214`（tgz 不是完整离线依赖包，也没有专门的离线 bundle）。

## 5. 分期 TODO 与验收标准

### P0：远程转写 + 麦克风按钮（无本地模型）
- [ ] 前端：`InputBar.jsx:2068` 旁加麦克风按钮；MediaRecorder / AudioWorklet 录音，转 16kHz 单声道 PCM 或 webm；录音中/转写中/失败状态；转写结果写入输入框（不自动发送）。
- [ ] 后端：`server.js` 新增 `POST /api/transcribe`（仿 `:1307`），把音频转发给已配置服务商的 `/audio/transcriptions`；限制大小（≤25MB）与时长；不落盘或用后即删。
- [ ] 配置与前端设置项（必须可在设置页配置）：`voice.enabled`、`voice.provider`（remote）、`voice.model`、`voice.language`（auto/zh/en）；在 `settings-config.js` 加条目，`config-store.js` 加默认值与归一化。
- [ ] 服务商不支持音频端点时：按钮置灰并提示，不报堆栈。
- [ ] 桌面版：验证麦克风权限（`main.cjs` 目前没有权限处理，默认行为要实测，必要时加 `setPermissionRequestHandler`，只放行本窗口的 media）。
- [ ] i18n（en/zh）、测试（路由 400/413/服务商失败、配置归一化）。
验收
- Web（127.0.0.1）与桌面版各录一段中文，转写文本进入输入框，可编辑后发送。
- 服务商无音频端点时不崩溃，设置页有明确提示。
- 新配置全部能在设置页修改并持久化；`npm test` 无新增失败。

### P1：本地 SenseVoice（离线）
- [ ] `sherpa-onnx-node` 加入 `optionalDependencies`；平台缺失时功能自动隐藏，不影响启动。
- [ ] 按需加载，闲置 N 分钟卸载（实测加载后 RSS 约 400MB）；识别放 worker 线程或子进程，不阻塞 server 事件循环。
- [ ] 模型管理器：`~/.codemini/models/`；清单含 URL、大小、sha256；下载可续传、校验失败即删；镜像可配（hf-mirror / ModelScope，需逐个核实模型是否有同名仓库）；离线导入（如 `codemini models import <tar>`）；设置页显示状态、进度、删除。
- [ ] 许可：在 NOTICE / 设置页显示 FunASR 许可署名与模型名；权重只在用户机器上下载，不进仓库、不进安装包。
- [ ] 桌面版：`electron-builder.config.cjs` 的 `asarUnpack` 增加 `**/node_modules/sherpa-onnx-*/**`（`.so/.dll/.dylib` 在 asar 内无法加载，自动解包行为需实测）。
- [ ] CI 冒烟：win x64/arm64、linux x64/arm64、mac x64/arm64 各跑一次加载 + 解码一段短音频。
- [ ] 配置：`voice.provider = remote | local`、`voice.local.model`、`voice.local.idle_unload_ms`、`voice.local.threads`，全部在设置页。
验收
- 断网环境下，导入离线包后中文/英文短句可转写。
- 本地识别期间 UI 与其他会话不卡顿。
- 闲置后进程内存回落；删除模型后功能自动回退并提示。
- CI 六个平台冒烟全绿（arm64 以实际可用 runner 为准，不可用的标注为未覆盖）。

### P2：记忆向量检索
- [ ] 配置先行：恢复 `memory.embedding`（`config-store.js:544` 不再删除），含 provider（remote/local）、model、dim、开关；前端设置页可改。
- [ ] 远程优先：调用服务商 `/embeddings`；不可用时静默退回纯 BM25。
- [ ] Worker：新增 `embed` job kind（`worker.js:310-326`，网络/模型调用放 `prepare`，写库放 `commit`）；沿用 `mem_index_state` 式幂等；模型或维度变化时可重建。
- [ ] Schema：新增 `mem_vec`（`vid`、`model_id`、`dim`、`vector BLOB`），不改 `mem_fts`；`memory/schema.js` 升版并写迁移。
- [ ] 检索：`access.js:163` `search()` 在 BM25 之外取向量 top-k，RRF 融合；授权/scope 过滤必须与 BM25 路径一致（先过滤再排序）；向量路径失败 → 纯 BM25。
- [ ] 本地可选包 `@codemini/embed`：依赖 `@huggingface/transformers`，安装时设置 `ONNXRUNTIME_NODE_INSTALL=skip` 避免下载 CUDA；默认 bge-small-zh-v1.5 q8；首次使用才安装与下载。
- [ ] 文档：更新 `docs/agents/memory-sqlite.md`，把 `memory/index.js:1` 的注释改为实际行为。
验收
- 关闭向量时行为与现状完全一致（测试对比）。
- 开启后，同义改写的查询能召回仅靠 BM25 召回不到的记忆（造一组中文用例）。
- 删除/撤销授权的记忆不会出现在向量结果里。
- 嵌入服务不可用时，检索仍返回 BM25 结果。

### P3：真机验证、离线 bundle、sqlite-vec 评估
- [ ] Kylin（x64 与 arm64）真机：安装、加载 sherpa、（可选）onnxruntime、录音/转写端到端。
- [ ] Windows + PowerShell 真机（含 arm64 如可得）。
- [ ] 离线 bundle 文档与脚本：主包 + 平台包 + 模型包的打包与校验，补 `deployment.md`（现状见 `:208-214`）。
- [ ] 评估 sqlite-vec：记忆条数超过约 5 万再考虑；需先验证 Electron 下 `loadExtension`；win-arm64 无预编译包，必须保留 BLOB 暴力检索作为回退。
验收
- Kylin 与 Windows 真机各完成一次完整流程并记录结果。
- 离线 bundle 在无外网机器上按文档可复现安装。
- sqlite-vec 是否引入有数据支撑的结论（延迟、内存、平台覆盖）。

## 6. 风险与未验证项

- Kylin glibc：V10 SP3 为 glibc 2.28（https://www.hikunpeng.com/developer/blog/details/0223170557992650010）。用 `strings` 查得 `libonnxruntime.so.1`（onnxruntime-node，x64 与 arm64）最低要 GLIBC_2.28，余量为零；sherpa x64 ≤2.16、arm64 2.17；sqlite-vec 2.17。**未在真 Kylin 上跑过。** 龙芯/申威等架构无预编译包。
- Electron 下 `node:sqlite` 的 `loadExtension`：**未验证**（只在 Node 24 下测过）。
- asar 动态库：sherpa/onnxruntime 的 `.so/.dll` 需要 `asarUnpack`；electron-builder 的自动解包范围**未验证**。N-API 插件一般不用按 Electron 重编（已确认 `.node` 含 `napi_*` 符号），`node-pty` 仍靠 `npmRebuild`。
- FunASR 许可：非 OSI，须署名、保留模型名，违反条款会自动终止授权。
- win-arm64：sqlite-vec 无预编译包；桌面版有 win-arm64 构建。
- Web 端 `getUserMedia` 需要安全上下文（127.0.0.1 可以；局域网 http 访问预计被浏览器拒绝，未查文档）。
- DeepSeek 是否有音频端点：**未知**，未在其文档中找到。
- 包体积：onnxruntime-node 单平台 66–318MB；transformers.js 还会带 onnxruntime-web 141MB，故不进主包。
- 中文识别/嵌入的真实准确率（WER、召回率）**未测**；下面只有延迟与体积。
- 以下协议或事实未核实：multilingual-e5-small 的许可；流式 zipformer 小模型的许可；Codex 语音是远程还是本地；Cline 是否内置语音/嵌入；hf-mirror 与 ModelScope 上各模型的可用性。
- 内存：SenseVoice 加载后 RSS 约 400MB，需要闲置卸载。

## 7. 实测数据

测试环境：Linux x64 沙箱，8 核，Node v24.22.3，2026-12-15（Asia/Shanghai），npm 默认源，模型来自 HF / GitHub Releases。仅短样本，不含 WER / 召回率；Kylin 与 Windows 上的数值**未测**。

- 嵌入：`@huggingface/transformers` + bge-small-zh-v1.5 q8，512 维。短句 p50 1.6ms，p95 2.1ms；32 条批量 32ms；加载（含首次下载）0.8s；RSS 249MB。查询「向量检索」与「记忆系统……想加向量」最相似（0.662，另两条 0.431、0.413）。
- 语音：`sherpa-onnx-node` + SenseVoice int8（2025-09-09），4 线程。5.6s 中文 decode 149ms，7.2s 英文 187ms；加载 1.2s；RSS 400MB。中文样例输出「放时间早上九点至下午五点」，疑似少了开头一个字，未对照原稿。
- 向量检索：sqlite-vec 0.1.9 在 `node:sqlite`（`allowExtension:true`）下可用。10 万条 × 512 维：vec0 KNN（k=10）约 70ms；JS 暴力余弦 211ms（另需约 580ms 读出 BLOB）；top1 一致。
- 安装体积（linux x64，`npm install`）：sherpa-onnx-node 35MB；sqlite-vec 1MB；onnxruntime-node 569MB；@huggingface/transformers 735MB；fastembed 560MB。
- 当前主包：`npm pack --dry-run` tarball 18.5MB，解包 37.1MB，2360 个文件；桌面安装包 v0.15.2 为 169–194MB。

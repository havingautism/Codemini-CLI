# Feishu mode

`codemini feishu serve` runs Codemini as a long-lived Feishu (Lark) bot. Each private chat and each group gets its own persistent Codemini session, visible in Web and desktop like any other session. Leave `feishu.transport` empty to use the built-in `@larksuiteoapi/node-sdk` long connection. Set `feishu.transport` to your own module when you need a different client; the two paths are separate.

## Commands

```
codemini feishu serve [--project <dir>] [--approval review|auto]
codemini feishu run <key> <task...> [--project <dir>] [--approval review|auto] [--post]
codemini feishu sessions          # bindings and serve status
codemini feishu reset <key>       # forget the binding; next message starts a new session
```

- `serve` takes a SQLite lease, so one serve runs per global data directory. Ctrl-C denies pending approvals, aborts runs, then stops the transport.
- `run` is a one-shot for scripts and for an external bot process (see the root `feishu.md`). It opens no long connection and loads no transport unless `--post` is given. Escalated commands are denied without a card. Chat output goes to stdout, diagnostics to stderr; exit code 0 = finished, 1 = run or CLI error, 130 = stopped by SIGINT/SIGTERM. `--post` also sends the output to the key's chat. It refuses while `serve` is running, because serve owns those sessions.

## Sessions

- Key: `p2p:<open_id>` for private chats, `group:<chat_id>` for groups. With `feishu.thread_sessions: true`, topic replies get `group:<chat_id>:thread:<thread_id|root_id>`.
- Mapping lives in the global SQLite database (`feishu_bindings`; additive tables, schema version unchanged). Message ids are de-duplicated in `feishu_seen` (kept 3 days).
- Messages for one key run strictly in order; different keys run in parallel up to `feishu.max_concurrency`. A message that arrives while its chat is busy queues and gets an `OneSecond` reaction if the adapter supports reactions.
- After `feishu.idle_reset_hours` (default 24) without activity, the next message starts a new session. The old session's latest compaction summary (or, if it never compacted, its last few turns) is prepended to that first message inside `<previous-session-summary>`. Nothing is added to the system prompt, so the prompt cache prefix is unchanged.
- In groups, messages are prefixed with `[sender name]` when the adapter supplies `senderName`.

Chat commands, handled by the bridge without queueing:

| Command | Effect |
|---|---|
| `/new`, `/reset` | Stop the current run, drop queued messages, bind a fresh session (no carry-over). |
| `/stop` | Stop the current run, drop queued messages, deny pending approvals. |
| `/status` | Key, session id, project, mode, approval mode, running/queued/pending approvals. |
| `/y`, `/always`, `/n` `[id-prefix]` | Text fallback for the oldest (or matching) pending approval. |
| `/help` | List these. |

Any other `/name` goes to Codemini as usual (commands and skills).

## Approvals

The default is `approval_mode: auto`: rule allows and the auto allowlist run directly, everything else goes to the LLM reviewer, and low/medium-risk commands it recommends run without asking. Anything it escalates becomes an approval card with **允许一次 / 始终允许 / 拒绝**.

- Card clicks and `/y` `/always` `/n` resolve approvals directly; they never wait in the chat's message queue, so a run waiting on approval cannot deadlock its own chat.
- Who may decide: the person whose message started the run, plus `feishu.approvers` (or, when empty, `feishu.allow_users`).
- **始终允许** applies to that Feishu session only. It is kept in memory for the session id and handed to each run's runtime (`createChatRuntime({ sessionAllowStore })`); it is not written to the project's saved permissions and is forgotten when serve restarts.
- No decision within `feishu.approval_timeout_s` (default 600) denies. A card that fails to send denies. `/stop`, `/new` and shutdown deny.
- `full_access` is refused unless `feishu.allow_full_access: true`.

## Access control

Only senders in `feishu.allow_users` (open_id), or anyone in a group listed in `feishu.allow_chats`, can use the bot. Everyone else gets a refusal that shows their open_id and chat id so you can add them. Groups require an @mention unless `feishu.require_mention: false`. Messages from bots are ignored.

## Settings (`feishu.*`)

| Key | Default | |
|---|---|---|
| `transport` | — | Empty uses the built-in client. A module path or package name uses your adapter instead. |
| `app_id`, `app_secret` | — | Built-in client credentials. `app_id` must be `cli_` plus 16 hex characters. |
| `domain` | `https://open.feishu.cn` | Open API origin for tokens, socket discovery, and replies. |
| `ws_url` | — | Optional `wss://host:port`. Rewrites only the host of the issued socket URL. |
| `insecure_tls` | `false` | Skip certificate checks for Feishu HTTPS and WSS only. |
| `transport_options` | `{}` | Passed to an external adapter. The built-in client ignores it. |
| `project_dir` | cwd | Project for new sessions; `--project` overrides. |
| `mode` | `code` | Execution mode for Feishu sessions only. |
| `approval_mode` | `auto` | `review`, `auto`; `full_access` needs `allow_full_access`. |
| `allow_users`, `allow_chats`, `approvers` | `[]` | open_id / chat_id lists. |
| `require_mention` | `true` | |
| `thread_sessions` | `false` | |
| `idle_reset_hours` | `24` | |
| `approval_timeout_s` | `600` | |
| `max_concurrency` | `2` | Runs across different chats. |
| `max_message_chars` | `4000` | Long replies are split on line breaks; code fences are closed and reopened. |
| `progress` | `true` | Send assistant text written alongside tool calls as it happens. |

## Transport adapter

`feishu.transport` names a module exporting `createFeishuTransport(options, { log })` (named or default). It returns:

```js
{
  start({ onMessage, onCardAction }),          // open the long connection, deliver events
  stop(),
  sendText({ chatId, text, replyTo, inThread }),  // -> { messageId }
  sendCard({ chatId, card, replyTo, inThread }),  // card = Feishu card JSON 2.0 -> { messageId }
  updateCard({ messageId, card }),
  addReaction({ messageId, emoji }),           // optional
}
```

Inbound shapes:

```js
// onMessage(message) — from im.message.receive_v1
{ messageId, chatId, chatType: 'p2p' | 'group', senderId /* open_id */, senderType, senderName,
  text /* mentions stripped */, mentionedBot, threadId, rootId }
// onCardAction(action) — from card.action.trigger; return value may carry { toast }
{ operatorId /* open_id */, value /* button behaviors[].value */, messageId, chatId }
```

Requirements:

- Deliver card actions on their own path. Do not put them in the same per-chat queue as messages (the stock `LarkChannel` does this by default; disable its chat queue). Both handlers return quickly, well inside Feishu's 3-second ack window.
- Approval buttons use `behaviors: [{ type: 'callback', value: { kind: 'codemini_approval', approvalId, decision } }]`. If your WebSocket client drops `card` frames, card buttons will not arrive; the text fallback still works.
- `sendText` must work before/without `start()` (used by `feishu run --post`).

Skeleton:

```js
// my-feishu-transport.mjs
import { createClient } from 'your-feishu-sdk';
export async function createFeishuTransport(options, { log }) {
  const client = createClient({ appId: options.appId, appSecret: process.env.FEISHU_APP_SECRET });
  return {
    async start({ onMessage, onCardAction }) {
      client.on('message', (event) => { onMessage(normalize(event)).catch(log.error); });
      client.on('cardAction', (event) => onCardAction({ operatorId: event.operator.open_id, value: event.action.value }));
      await client.connect();
    },
    stop: () => client.close(),
    sendText: ({ chatId, text, replyTo, inThread }) => client.send({ chatId, replyTo, inThread, msgType: 'text', content: { text } }),
    sendCard: ({ chatId, card, replyTo, inThread }) => client.send({ chatId, replyTo, inThread, msgType: 'interactive', content: card }),
    updateCard: ({ messageId, card }) => client.patch(messageId, card),
  };
}
```

Code: `src/core/feishu/` (`bridge.js`, `keyed-queue.js`, `approvals.js`, `transport.js`, `store.js`, `runner.js`, `output.js`, `config.js`), CLI in `src/commands/feishu.js`, tests in `tests/feishu-bridge.test.js` and `tests/feishu-runtime-scope.test.js`.

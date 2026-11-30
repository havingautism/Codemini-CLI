import test from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import { connectionHostFromWsUrl, normalizeFeishuDomain } from '../src/core/feishu/endpoints.js';
import { normalizeCardAction, normalizeInboundMessage } from '../src/core/feishu/message.js';
import { normalizeFeishuConfig } from '../src/core/feishu/config.js';
import { createBuiltinFeishuTransport } from '../src/core/feishu/builtin-transport.js';
import { loadFeishuTransport } from '../src/core/feishu/transport.js';
import { publicConfig } from '../codemini-web/lib/web-security.js';
import { validateWebConfigValue } from '../codemini-web/shared/web-config-policy.js';

const appId = 'cli_0123456789abcdef';

function fakeLark() {
  const captured = {};
  return {
    captured,
    LoggerLevel: { error: 1 },
    EventDispatcher: class {
      register(handlers) { captured.handlers = handlers; return this; }
    },
    Client: class {
      constructor(options) { captured.client = options; }
      request = async () => ({ bot: { open_id: 'ou_bot' } });
      im = { v1: {
        message: {
          reply: async (payload) => { captured.reply = payload; return { data: { message_id: 'om_reply' } }; },
          create: async (payload) => { captured.create = payload; return { data: { message_id: 'om_new' } }; },
          patch: async (payload) => { captured.patch = payload; },
        },
        messageReaction: { create: async (payload) => { captured.reaction = payload; } },
      } };
    },
    WSClient: class {
      constructor(options) { captured.ws = options; }
      start() { thisReady(captured); }
      close() { captured.closed = true; }
    },
  };
}

function thisReady(captured) {
  captured.ws.onReady?.();
}

test('domain and websocket host parsing', () => {
  assert.equal(normalizeFeishuDomain(''), 'https://open.feishu.cn');
  assert.equal(normalizeFeishuDomain('https://open.internal.example/'), 'https://open.internal.example');
  assert.throws(() => normalizeFeishuDomain('https://user:pass@open.internal.example'), /credentials/);
  assert.equal(connectionHostFromWsUrl(''), '');
  assert.equal(connectionHostFromWsUrl('wss://msg.internal.example:8443/ws/v2?ticket=1'), 'msg.internal.example:8443');
  assert.throws(() => connectionHostFromWsUrl('https://msg.internal.example'), /wss/);
});

test('inbound text strips the bot mention and card clicks keep the button value', () => {
  const message = normalizeInboundMessage({
    event: {
      sender: { sender_id: { open_id: 'ou_bruce' }, sender_type: 'user' },
      message: {
        message_id: 'om_1', chat_id: 'oc_group', chat_type: 'group', message_type: 'text',
        content: JSON.stringify({ text: '@_user_1 看一下入口' }),
        mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot' }, name: 'Codemini' }],
        thread_id: 'omt_1',
      },
    },
  }, { botOpenId: 'ou_bot' });
  assert.equal(message.text, '看一下入口');
  assert.equal(message.mentionedBot, true);
  assert.equal(message.senderType, 'user');
  assert.equal(message.threadId, 'omt_1');
  assert.equal(normalizeInboundMessage({
    event: { sender: { sender_type: 'app', sender_id: { open_id: 'ou_bot' } }, message: { message_id: 'om_b', chat_type: 'p2p', content: '{"text":"hi"}' } },
  }).senderType, 'bot');
  const action = normalizeCardAction({
    event: { operator: { open_id: 'ou_bruce' }, action: { value: { kind: 'codemini_approval', decision: 'once' } }, context: { open_message_id: 'om_c', open_chat_id: 'oc_dm' } },
  });
  assert.equal(action.operatorId, 'ou_bruce');
  assert.equal(action.value.decision, 'once');
  assert.equal(action.messageId, 'om_c');
});

test('built-in client rewrites the socket host and skips certificates only for Feishu', async () => {
  const lark = fakeLark();
  const seen = [];
  const transport = await createBuiltinFeishuTransport({
    app_id: appId,
    app_secret: 'secret',
    domain: 'https://open.internal.example',
    ws_url: 'wss://msg.internal.example:8443',
    insecure_tls: true,
  }, { log: { warn() {}, error() {} }, lark });
  await transport.start({
    onMessage: async (message) => { seen.push(message); },
    onCardAction: async () => ({ toast: '已允许一次' }),
  });
  assert.equal(transport.domain, 'https://open.internal.example');
  assert.equal(transport.connectionHost, 'msg.internal.example:8443');
  assert.equal(lark.captured.ws.domain, 'https://open.internal.example');
  assert.equal(lark.captured.ws.connectionHost, 'msg.internal.example:8443');
  assert.equal(lark.captured.client.domain, 'https://open.internal.example');
  assert.ok(lark.captured.ws.agent instanceof https.Agent);
  assert.equal(lark.captured.ws.agent.options.rejectUnauthorized, false);
  assert.equal(lark.captured.client.httpInstance.defaults.httpsAgent, lark.captured.ws.agent);

  const sent = await transport.sendText({ chatId: 'oc_dm', text: '结果', replyTo: 'om_user', inThread: true });
  assert.equal(sent.messageId, 'om_reply');
  assert.equal(lark.captured.reply.data.msg_type, 'text');
  assert.equal(JSON.parse(lark.captured.reply.data.content).text, '结果');
  assert.equal(lark.captured.reply.data.reply_in_thread, true);

  await lark.captured.handlers['im.message.receive_v1']({
    event: {
      sender: { sender_id: { open_id: 'ou_bruce' }, sender_type: 'user' },
      message: { message_id: 'om_in', chat_id: 'oc_group', chat_type: 'group', message_type: 'text', content: '{"text":"@_user_1 hi"}', mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot' } }] },
    },
  });
  assert.equal(seen[0].text, 'hi');
  assert.equal(seen[0].mentionedBot, true);
  const toast = await lark.captured.handlers['card.action.trigger']({
    event: { operator: { open_id: 'ou_bruce' }, action: { value: { decision: 'once' } }, context: { open_message_id: 'om_c' } },
  });
  assert.equal(toast.toast.content, '已允许一次');
  await transport.stop();
  assert.equal(lark.captured.closed, true);
});

test('an external transport still wins when both are configured', async () => {
  const loaded = await loadFeishuTransport({
    transport: new URL('./fixtures/not-used.mjs', import.meta.url).pathname,
    app_id: appId,
    app_secret: 'secret',
  }, {
    importer: async () => ({
      createFeishuTransport: (options) => ({
        options,
        start: async () => {}, stop: async () => {}, sendText: async () => ({}), sendCard: async () => ({}), updateCard: async () => {},
      }),
    }),
  });
  assert.deepEqual(loaded.options, {});
  await assert.rejects(() => createBuiltinFeishuTransport({ app_id: 'not-an-official-id', app_secret: 'x' }), /cli_/);
});

test('settings accept the Feishu connection fields and hide the secret', async () => {
  const config = normalizeFeishuConfig({
    app_id: appId, app_secret: 'top-secret', domain: 'https://open.internal.example', ws_url: 'wss://msg.internal.example', insecure_tls: true,
  });
  assert.equal(config.insecure_tls, true);
  assert.equal(config.app_secret, 'top-secret');
  const published = publicConfig({ feishu: config });
  assert.equal(published.feishu.app_secret, undefined);
  assert.equal(published.feishu.hasAppSecret, true);
  assert.equal(published.feishu.ws_url, 'wss://msg.internal.example');
  assert.doesNotThrow(() => validateWebConfigValue('feishu.ws_url', 'wss://msg.internal.example:443'));
  assert.doesNotThrow(() => validateWebConfigValue('feishu.domain', ''));
  assert.doesNotThrow(() => validateWebConfigValue('feishu.insecure_tls', true));
  assert.throws(() => validateWebConfigValue('feishu.ws_url', 'https://msg.internal.example'));
  assert.throws(() => validateWebConfigValue('feishu.insecure_tls', 'true'));
  assert.throws(() => normalizeFeishuConfig({ ws_url: 'not a url' }), /wss/);

  globalThis.localStorage = { getItem: () => null, setItem: () => {} };
  globalThis.document = { documentElement: {} };
  const { buildSettingsFields } = await import('../codemini-web/client/src/lib/settings-config.js');
  const { SETTINGS_TABS } = await import('../codemini-web/client/src/lib/settings-options.js');
  const { setLocale } = await import('../codemini-web/client/i18n/index.js');
  assert.ok(SETTINGS_TABS.some((tab) => tab.id === 'feishu'));
  for (const locale of ['zh', 'en']) {
    setLocale(locale);
    const fields = buildSettingsFields().filter((field) => field.tab === 'feishu');
    assert.deepEqual(fields.map((field) => field.path), [
      'feishu.app_id', 'feishu.app_secret', 'feishu.domain', 'feishu.ws_url', 'feishu.insecure_tls',
      'feishu.allow_users', 'feishu.allow_chats', 'feishu.transport',
    ]);
    assert.equal(fields.find((field) => field.path === 'feishu.app_secret').type, 'password');
    assert.equal(fields.find((field) => field.path === 'feishu.insecure_tls').control, 'switch');
    assert.ok(fields.every((field) => field.label && field.help && field.label !== field.path));
  }
});

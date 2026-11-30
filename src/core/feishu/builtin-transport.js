import http from 'node:http';
import https from 'node:https';
import axios from 'axios';
import { FEISHU_APP_ID, connectionHostFromWsUrl, normalizeFeishuDomain } from './endpoints.js';
import { normalizeCardAction, normalizeInboundMessage } from './message.js';

const READY_MS = 30000;

function createHttp(insecure) {
  const agent = insecure ? new https.Agent({ rejectUnauthorized: false }) : undefined;
  const instance = axios.create({
    ...(agent ? { httpsAgent: agent, httpAgent: new http.Agent() } : {}),
  });
  instance.interceptors.response.use((response) => response.data);
  return { instance, agent };
}

function messageIdFrom(response) {
  const id = response?.data?.message_id || response?.message_id || '';
  if (!id && response?.code) throw new Error(`Feishu send failed: ${response.code} ${response.msg || ''}`.trim());
  return { messageId: String(id || '') };
}

/**
 * Built-in Feishu long connection. `feishu.transport` still wins when set, so an
 * external adapter can be tested beside this client.
 */
export async function createBuiltinFeishuTransport(feishu, { log = console, lark } = {}) {
  const appId = String(feishu?.app_id || '').trim();
  const appSecret = String(feishu?.app_secret || '').trim();
  if (!appId || !appSecret) {
    throw new Error('Set feishu.app_id and feishu.app_secret to use the built-in Feishu client, or set feishu.transport to an external adapter.');
  }
  if (!FEISHU_APP_ID.test(appId)) {
    throw new Error(`Feishu app id "${appId}" is not a cli_ plus 16 hex characters. The built-in client follows the official SDK; use feishu.transport for another id shape.`);
  }
  const domain = normalizeFeishuDomain(feishu?.domain);
  const connectionHost = connectionHostFromWsUrl(feishu?.ws_url);
  const insecure = feishu?.insecure_tls === true;
  const sdk = lark || await import('@larksuiteoapi/node-sdk');
  const { instance, agent } = createHttp(insecure);
  const client = new sdk.Client({
    appId,
    appSecret,
    domain,
    httpInstance: instance,
    loggerLevel: sdk.LoggerLevel.error,
    logger: log,
  });
  let ws = null;
  let botOpenId = '';

  const send = async ({ chatId, replyTo, inThread, msgType, content }) => {
    const body = { content: JSON.stringify(content), msg_type: msgType };
    if (replyTo) {
      return messageIdFrom(await client.im.v1.message.reply({
        path: { message_id: replyTo },
        data: { ...body, ...(inThread ? { reply_in_thread: true } : {}) },
      }));
    }
    if (!chatId) throw new Error('Feishu reply needs a chat id');
    return messageIdFrom(await client.im.v1.message.create({
      params: { receive_id_type: 'chat_id' },
      data: { receive_id: chatId, ...body },
    }));
  };

  return {
    domain,
    connectionHost,
    insecure,
    async start({ onMessage, onCardAction }) {
      const dispatcher = new sdk.EventDispatcher({}).register({
        'im.message.receive_v1': (data) => {
          const message = normalizeInboundMessage(data, { botOpenId });
          if (!message?.messageId) return undefined;
          // Do not await: the open platform acks this handler, and a slow reply must not expire the event.
          Promise.resolve(onMessage?.(message)).catch((error) => log.error?.(`[feishu] inbound failed: ${error?.message || error}`));
          return undefined;
        },
        'card.action.trigger': async (data) => {
          const result = await onCardAction?.(normalizeCardAction(data));
          if (result?.toast) return { toast: { type: 'info', content: String(result.toast) } };
          return undefined;
        },
      });
      await new Promise((resolve, reject) => {
        let settled = false;
        let timer;
        const finish = (error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (error) reject(error);
          else resolve();
        };
        timer = setTimeout(() => {
          finish(new Error('Feishu long connection was not ready within 30s. Check the Open API origin, WebSocket host, app credentials, and the certificate switch.'));
        }, READY_MS);
        ws = new sdk.WSClient({
          appId,
          appSecret,
          domain,
          httpInstance: instance,
          ...(agent ? { agent } : {}),
          ...(connectionHost ? { connectionHost } : {}),
          loggerLevel: sdk.LoggerLevel.error,
          logger: log,
          onReady: () => finish(),
          onError: (error) => finish(error instanceof Error ? error : new Error(String(error || 'Feishu long connection failed'))),
        });
        Promise.resolve(ws.start({ eventDispatcher: dispatcher })).catch(finish);
      }).catch(async (error) => {
        try { ws?.close?.({ force: true }); } catch { /* already closed */ }
        ws = null;
        throw error;
      });
      try {
        const info = await client.request({ method: 'GET', url: '/open-apis/bot/v3/info' });
        botOpenId = String(info?.bot?.open_id || info?.data?.bot?.open_id || '');
      } catch (error) {
        log.warn?.(`[feishu] bot open_id unavailable; a group @ of anyone counts as mentioning the bot: ${error?.message || error}`);
      }
    },
    async stop() {
      try { ws?.close?.({ force: true }); } catch { /* already closed */ }
      ws = null;
    },
    sendText: ({ chatId, text, replyTo, inThread }) => send({ chatId, replyTo, inThread, msgType: 'text', content: { text } }),
    sendCard: ({ chatId, card, replyTo, inThread }) => send({ chatId, replyTo, inThread, msgType: 'interactive', content: card }),
    async updateCard({ messageId, card }) {
      await client.im.v1.message.patch({ path: { message_id: messageId }, data: { content: JSON.stringify(card) } });
    },
    async addReaction({ messageId, emoji }) {
      await client.im.v1.messageReaction.create({
        path: { message_id: messageId },
        data: { reaction_type: { emoji_type: emoji } },
      });
    },
  };
}

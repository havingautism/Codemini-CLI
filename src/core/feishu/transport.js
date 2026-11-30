import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Feishu transport adapter contract. Codemini ships no Feishu SDK; a transport
 * module wraps whichever SDK you use (for example an intranet one).
 *
 * The module named by `feishu.transport` (absolute/relative path or package
 * name) must export `createFeishuTransport(options, context)` (named or
 * default), returning or resolving to an object with:
 *
 *   start({ onMessage, onCardAction }): Promise<void>
 *     Open the long connection and deliver events. Call the handlers for every
 *     event; both return quickly (they never wait for an agent run), so the
 *     transport must NOT serialise card actions behind message handlers.
 *     onMessage(message: FeishuInboundMessage): Promise<void>
 *     onCardAction(action: FeishuCardAction): Promise<{ toast?: string } | void>
 *   stop(): Promise<void>
 *   sendText({ chatId, text, replyTo?, inThread? }): Promise<{ messageId?: string }>
 *   sendCard({ chatId, card, replyTo?, inThread? }): Promise<{ messageId?: string }>
 *     `card` is Feishu card JSON 2.0 (schema '2.0'); send it as an interactive message.
 *   updateCard({ messageId, card }): Promise<void>
 *   addReaction?({ messageId, emoji }): Promise<void>      optional
 *
 * sendText must work without start(), so `codemini feishu run --post` can
 * reply without opening a second long connection.
 *
 * FeishuInboundMessage (normalised from im.message.receive_v1):
 *   { messageId, chatId, chatType: 'p2p'|'group', senderId: open_id,
 *     senderType?: 'user'|'bot', senderName?, text (mentions stripped),
 *     mentionedBot?: boolean, threadId?, rootId? }
 * FeishuCardAction (from card.action.trigger):
 *   { operatorId: open_id, value: object (button behaviors[].value as sent),
 *     messageId?, chatId? }
 *
 * `context` is `{ log }`. Credentials belong in `feishu.transport_options` or
 * the adapter's own environment variables, never in Codemini code.
 */
export const TRANSPORT_METHODS = ['start', 'stop', 'sendText', 'sendCard', 'updateCard'];

export function assertFeishuTransport(transport) {
  const missing = TRANSPORT_METHODS.filter((name) => typeof transport?.[name] !== 'function');
  if (missing.length) throw new Error(`Feishu transport is missing: ${missing.join(', ')}`);
  return transport;
}

function resolveSpecifier(specifier, cwd) {
  if (/^(\.{1,2}[\\/]|[\\/]|[A-Za-z]:[\\/])/.test(specifier)) return pathToFileURL(path.resolve(cwd, specifier)).href;
  return specifier;
}

/** Load the adapter lazily, so Codemini never needs a Feishu SDK installed. */
export async function loadFeishuTransport(feishuConfig, { cwd = process.cwd(), log = console, importer = (id) => import(id) } = {}) {
  const specifier = String(feishuConfig?.transport || '').trim();
  if (!specifier) {
    throw new Error('Set feishu.transport to a module exporting createFeishuTransport (see src/core/feishu/transport.js).');
  }
  let mod;
  try {
    mod = await importer(resolveSpecifier(specifier, cwd));
  } catch (error) {
    throw new Error(`Could not load Feishu transport "${specifier}": ${error?.message || error}`);
  }
  const factory = mod?.createFeishuTransport || mod?.default?.createFeishuTransport || mod?.default;
  if (typeof factory !== 'function') throw new Error(`Feishu transport "${specifier}" does not export createFeishuTransport.`);
  return assertFeishuTransport(await factory(feishuConfig.transport_options || {}, { log }));
}

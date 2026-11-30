function eventBody(data) {
  if (data?.event && (data.event.message || data.event.sender || data.event.action || data.event.operator)) return data.event;
  return data || {};
}

function messageText(message) {
  const raw = typeof message?.content === 'string' ? message.content : '';
  if (!raw.trim() || (message?.message_type && message.message_type !== 'text')) return '';
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed?.text === 'string' ? parsed.text : '';
  } catch {
    return raw;
  }
}

/** Normalise an im.message.receive_v1 payload into a FeishuInboundMessage. */
export function normalizeInboundMessage(data, { botOpenId = '' } = {}) {
  const event = eventBody(data);
  const message = event.message;
  if (!message) return null;
  const mentions = Array.isArray(message.mentions) ? message.mentions : [];
  let text = messageText(message);
  for (const mention of mentions) {
    const key = String(mention?.key || '');
    if (key) text = text.split(key).join(' ');
  }
  text = text.replace(/[ \t]{2,}/g, ' ').trim();
  const sender = event.sender || {};
  const senderId = sender.sender_id?.open_id || (typeof sender.sender_id === 'string' ? sender.sender_id : '') || '';
  const mentionedBot = mentions.some((mention) => {
    const id = mention?.id?.open_id || (typeof mention?.id === 'string' ? mention.id : '');
    return Boolean(id) && id === botOpenId;
  });
  const chatType = message.chat_type === 'group' ? 'group' : 'p2p';
  return {
    messageId: String(message.message_id || ''),
    chatId: String(message.chat_id || ''),
    chatType,
    senderId: String(senderId),
    senderType: sender.sender_type === 'app' ? 'bot' : 'user',
    senderName: String(sender.sender_id?.name || ''),
    text,
    mentionedBot: chatType === 'group' ? (botOpenId ? mentionedBot : mentions.length > 0) : false,
    threadId: String(message.thread_id || ''),
    rootId: String(message.root_id || ''),
  };
}

/** Normalise a card.action.trigger payload into a FeishuCardAction. */
export function normalizeCardAction(data) {
  const event = eventBody(data);
  const value = event.action?.value;
  return {
    operatorId: String(event.operator?.open_id || ''),
    value: value && typeof value === 'object' ? value : {},
    messageId: String(event.context?.open_message_id || ''),
    chatId: String(event.context?.open_chat_id || ''),
  };
}

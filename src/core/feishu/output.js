import { APPROVAL_ACTION_KIND } from './approvals.js';

/**
 * Split long replies for chat. Prefers line breaks, and closes/reopens a code
 * fence that straddles a split so each message still renders.
 */
export function chunkText(text, maxChars = 4000) {
  const source = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!source) return [];
  const chunks = [];
  let rest = source;
  let openFence = '';
  const fenceMark = (line) => {
    const lang = String(line || '').trim().slice(3).trim().split(/\s/)[0] || '';
    return `\`\`\`${lang}`.slice(0, 24);
  };
  while (rest.length) {
    const prefix = openFence ? `${openFence}\n` : '';
    const budget = Math.max(1, maxChars - prefix.length - 4);
    let piece;
    if (rest.length <= budget) {
      piece = rest;
      rest = '';
    } else {
      let cut = rest.lastIndexOf('\n', budget);
      if (cut < budget * 0.5) cut = budget;
      cut = Math.max(1, Math.min(cut, rest.length));
      piece = rest.slice(0, cut);
      rest = rest.slice(cut).replace(/^\n/, '');
    }
    let body = openFence ? `${openFence}\n${piece}` : piece;
    const fences = piece.match(/^\s*```.*$/gm) || [];
    let fence = openFence;
    for (const line of fences) fence = fence ? '' : fenceMark(line);
    if (fence && rest) body += '\n```';
    openFence = fence;
    chunks.push(body);
  }
  return chunks;
}

const plain = (content) => ({ tag: 'markdown', content });

function describeTool(request = {}) {
  const args = request.arguments || {};
  const command = typeof args.command === 'string' ? args.command : '';
  if (command) return { title: request.name || 'shell', detail: `\`\`\`\n${command.slice(0, 1500)}\n\`\`\`` };
  const target = args.path || args.file_path || args.url || '';
  return { title: request.displayName || request.name || 'tool', detail: target ? `\`${String(target).slice(0, 500)}\`` : '' };
}

/** Feishu card JSON 2.0 with three callback buttons carrying {kind, approvalId, decision}. */
export function buildApprovalCard({ approvalId, request, timeoutS }) {
  const { title, detail } = describeTool(request);
  const details = request?.approvalDetails || {};
  const risk = details.risk ? `风险：**${details.risk}**` : '';
  const evaluation = details.evaluation || {};
  const reason = [evaluation.description, evaluation.sideEffects].filter(Boolean).join('\n');
  const button = (text, decision, type) => ({
    tag: 'button',
    text: { tag: 'plain_text', content: text },
    type,
    behaviors: [{ type: 'callback', value: { kind: APPROVAL_ACTION_KIND, approvalId, decision } }],
  });
  return {
    schema: '2.0',
    config: { update_multi: true },
    header: { title: { tag: 'plain_text', content: `需要审批：${title}` }, template: 'orange' },
    body: {
      elements: [
        ...(detail ? [plain(detail)] : []),
        ...(risk || reason ? [plain([risk, reason].filter(Boolean).join('\n'))] : []),
        plain(`${timeoutS} 秒内未处理将自动拒绝。也可以回复 \`/y\`、\`/always\` 或 \`/n\`。`),
        { tag: 'column_set', columns: [
          { tag: 'column', elements: [button('允许一次', 'once', 'primary')] },
          { tag: 'column', elements: [button('始终允许', 'always', 'default')] },
          { tag: 'column', elements: [button('拒绝', 'reject', 'danger')] },
        ] },
      ],
    },
  };
}

const OUTCOME_TEXT = {
  once: '已允许一次', always: '已始终允许（仅本飞书会话）', reject: '已拒绝',
  timeout: '超时，已自动拒绝', headless: '需要人工审批，一次性运行无法审批，已拒绝', stopped: '运行已停止，已拒绝', unsent: '审批卡片发送失败，已拒绝',
};

export function buildResolvedApprovalCard({ request, outcome, by = '' }) {
  const { title, detail } = describeTool(request);
  return {
    schema: '2.0',
    config: { update_multi: true },
    header: { title: { tag: 'plain_text', content: `${OUTCOME_TEXT[outcome] || outcome}：${title}` }, template: outcome === 'once' || outcome === 'always' ? 'green' : 'grey' },
    body: { elements: [...(detail ? [plain(detail)] : []), ...(by ? [plain(`操作人：<at id=${by}></at>`)] : [])] },
  };
}

export { OUTCOME_TEXT };

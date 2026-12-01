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

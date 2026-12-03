// Readable Markdown view (diagram block 9). Derived and disposable: it is
// produced through the access layer, never edited back into SQLite.

export function renderMarkdownView(access, { scopes = [], includeCandidates = false } = {}) {
  const items = access.list({ scopes, includeCandidates, layers: ['L0', 'L1'] });
  const groups = new Map();
  for (const item of items) {
    const key = `${item.scope.type}:${item.scope.id}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  const out = ['# Memory', '', '> Generated view. Edit memory through Codemini, not this file.', ''];
  for (const [scope, list] of groups) {
    out.push(`## ${scope}`, '');
    for (const item of list) {
      const tag = [item.layer, item.category, item.epistemic === 'inference' ? 'inference' : '', item.status === 'candidate' ? 'unverified' : '']
        .filter(Boolean).join(', ');
      out.push(`- ${item.summary || item.content} _(${tag}; v${item.version}; ${item.factId})_`);
    }
    out.push('');
  }
  return out.join('\n');
}

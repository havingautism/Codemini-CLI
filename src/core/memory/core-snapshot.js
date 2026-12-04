// L0 core memory injection (diagram blocks 2 and 3, Frozen Snapshot).
// The snapshot is rendered once per session and kept byte-identical so the
// prompt-cache prefix survives. On each turn the runtime asks
// planSnapshotRefresh(): edits become a small correction block in the
// volatile tail; a delete or revoke of a frozen fact forces a rebuild,
// because deleted content must not keep riding in the cached prefix.

import { createHash } from 'node:crypto';
import { estimateMemoryTokens } from '../memory-token-budget.js';

/** Scope tells the model where a fact applies; a bare fact from another repo's context reads as local. */
export function scopeLabel(item) {
  const type = item?.scope?.type || item?.scopeType || '';
  if (type === 'user') return '(personal, all projects) ';
  if (type === 'project') return '(this project) ';
  return '';
}

function line(item) {
  const text = item.summary && item.summary !== item.content ? `${item.summary}: ${item.content}` : item.content;
  return `- [${item.factId}] ${scopeLabel(item)}${text.replace(/\s+/g, ' ').trim()}`;
}

export function buildCoreSnapshot(access, { scopes = [], maxTokens = 600 } = {}) {
  const items = access.listCore({ scopes });
  const lines = [];
  const facts = [];
  for (const item of items) {
    const next = line(item);
    const candidate = ['<core_memory>', ...lines, next, '</core_memory>'].join('\n');
    if (estimateMemoryTokens(candidate) > maxTokens) break;
    lines.push(next);
    facts.push({ factId: item.factId, vid: item.vid });
  }
  const text = lines.length ? ['<core_memory>', ...lines, '</core_memory>'].join('\n') : '';
  return { text, facts, digest: createHash('sha256').update(text).digest('hex').slice(0, 16) };
}

/**
 * @returns {{ action: 'keep'|'correct'|'rebuild', corrections: string, removed: string[], changed: string[] }}
 */
export function planSnapshotRefresh(access, frozen, { scopes = [] } = {}) {
  const live = new Map(access.listCore({ scopes }).map((item) => [item.factId, item]));
  const removed = [];
  const changed = [];
  for (const fact of frozen?.facts || []) {
    const current = live.get(fact.factId);
    if (!current) {
      // Could be demoted to L1 rather than deleted; check whether it is still readable.
      const readable = access.read(fact.factId, { purpose: 'context_injection', includeCandidates: false });
      if (!readable || readable.disputed) removed.push(fact.factId);
      else if (readable.vid !== fact.vid) changed.push(readable);
      continue;
    }
    if (current.vid !== fact.vid) changed.push(current);
  }
  if (removed.length) return { action: 'rebuild', corrections: '', removed, changed: changed.map((item) => item.factId) };
  if (!changed.length) return { action: 'keep', corrections: '', removed, changed: [] };
  const corrections = [
    '<memory_corrections>',
    'These entries supersede the same ids in <core_memory>:',
    ...changed.map(line),
    '</memory_corrections>'
  ].join('\n');
  return { action: 'correct', corrections, removed, changed: changed.map((item) => item.factId) };
}

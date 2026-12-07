// Memory tools for `memory.engine: 'sqlite'`. Every call goes through the
// access layer with a fresh read: grants are applied before Top-K, and
// tombstones and the current version are checked on the latest state.
// Definitions are static strings so the tool block stays prompt-cache stable.

import path from 'node:path';
import { classifyScope, placeUserScoped } from './admission.js';
import { getRuntimeMemoryEngine, kickMemoryWorker } from './runtime.js';
import { recordMemoryUse } from './writer.js';

export const SQLITE_MEMORY_READ_TOOLS = Object.freeze(['memory_search', 'memory_read', 'session_search']);
export const SQLITE_MEMORY_WRITE_TOOLS = Object.freeze(['save_memory', 'forget_memory']);
export const LEGACY_ONLY_MEMORY_TOOLS = Object.freeze(['list_memory', 'search_memory', 'dream_consolidate']);

const fn = (name, description, properties, required = []) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required } }
});

export const SQLITE_MEMORY_TOOL_DEFINITIONS = Object.freeze({
  memory_search: fn('memory_search',
    'Search saved memory (BM25). Returns current, permitted entries with fact_id; project entries win over user ones.',
    {
      query: { type: 'string' },
      scope: { type: 'string', enum: ['all', 'project', 'user'], description: 'Default all.' },
      k: { type: 'number', description: '1-10. Default 5.' }
    }, ['query']),
  memory_read: fn('memory_read',
    'Read one memory by fact_id. as_of: what was recorded then; valid_at: what was true then (ISO time). history lists versions.',
    {
      fact_id: { type: 'string' },
      as_of: { type: 'string' },
      valid_at: { type: 'string' },
      history: { type: 'boolean' }
    }, ['fact_id']),
  session_search: fn('session_search',
    'Search raw records from past sessions in this project (evidence, not conclusions).',
    { query: { type: 'string' }, k: { type: 'number', description: '1-10. Default 5.' } }, ['query']),
  save_memory: fn('save_memory',
    'Save a durable fact the user asked to remember: lasting preference or stable project convention. No secrets or one-offs.',
    {
      content: { type: 'string' },
      summary: { type: 'string', description: 'Under 80 characters.' },
      scope: { type: 'string', enum: ['project', 'user'], description: 'Omit to auto-classify.' },
      kind: { type: 'string', enum: ['preference', 'decision', 'domain', 'experience'], description: 'Default preference.' },
      pin: { type: 'boolean', description: 'Keep in core memory every session.' },
      replaces: { type: 'string', description: 'Fact id of a stored memory this corrects or updates. Keeps its history; do not forget_memory + save for a change.' }
    }, ['content']),
  forget_memory: fn('forget_memory', 'Delete a stored memory by its fact id (from <core_memory>, <retrieved_memory> or memory_search) when the user asks to forget it. Takes effect on the next read and it is not re-learned. To change a memory use save_memory with replaces instead.',
    { id: { type: 'string' } }, ['id'])
});

function parseTime(value) {
  if (value == null || value === '') return null;
  const ms = Date.parse(String(value));
  if (!Number.isFinite(ms)) throw new Error(`invalid time: ${value}`);
  return ms;
}

const clampK = (k) => Math.max(1, Math.min(10, Number(k) || 5));

function disputedTag(item) {
  return item?.disputed ? ` [DISPUTED: ${item.dispute_note || 'contradicted by repo files'}; verify before relying on it]` : '';
}

function compact(item) {
  return {
    fact_id: item.factId,
    scope: item.scope.type,
    category: item.category,
    layer: item.layer,
    version: item.version,
    epistemic: item.epistemic,
    content: item.content,
    ...(item.summary && item.summary !== item.content ? { summary: item.summary } : {}),
    source: item.source?.ref || item.source?.kind || '',
    ...(item.disputed ? { disputed: true, dispute_note: item.disputeNote || '' } : {})
  };
}

export function buildSqliteMemoryTools({ config, workspaceRoot }) {
  const engine = () => {
    const value = getRuntimeMemoryEngine({ config, workspaceRoot });
    if (!value) throw new Error('memory engine is not sqlite');
    return value;
  };
  const scopesFor = (scope, current) => {
    if (scope === 'project') return current.scopes.project ? [current.scopes.project] : [current.scopes.user];
    if (scope === 'user') return [current.scopes.user];
    return undefined; // access-layer default: [project, user]
  };

  const handlers = {
    memory_search: async (args = {}) => {
      const current = engine();
      const items = current.access.search(String(args.query || ''), { k: clampK(args.k), scopes: scopesFor(args.scope, current) });
      return { query: String(args.query || ''), items: items.map(compact) };
    },
    memory_read: async (args = {}) => {
      const current = engine();
      const factId = String(args.fact_id || '');
      if (args.history === true) return { fact_id: factId, versions: current.access.history(factId).map(compact) };
      const item = current.access.read(factId, { asOfMs: parseTime(args.as_of), validAtMs: parseTime(args.valid_at) });
      // Reading the current version in full is a use (decay/promotion signal).
      if (item && !args.as_of && !args.valid_at) { try { recordMemoryUse(current.store, [item.factId]); } catch { /* best effort */ } }
      return { fact_id: factId, item: item ? compact(item) : null };
    },
    session_search: async (args = {}) => {
      const current = engine();
      const scopes = current.scopes.project ? [current.scopes.project] : [current.scopes.user];
      const items = current.access.sessionSearch(String(args.query || ''), { k: clampK(args.k), scopes });
      return { query: String(args.query || ''), items: items.map(compact) };
    },
    save_memory: async (args = {}) => {
      const current = engine();
      let content = String(args.content || '');
      if (args.replaces) {
        // A change is a new version of the same fact (bitemporal history), not delete + add.
        const existing = current.access.read(String(args.replaces), { includeCandidates: true });
        if (!existing) throw new Error(`memory ${args.replaces} not found or not accessible`);
        const updated = current.writer.update({ factId: existing.factId, expectedRevision: existing.revision, content,
          summary: args.summary ? String(args.summary) : undefined, source: { kind: 'user', ref: 'save_memory' } });
        kickMemoryWorker(current);
        return { ok: true, fact_id: updated.factId, version: updated.version, replaced: true, scope: existing.scope?.type };
      }
      // User scope must hold project-independent text (repo clauses dropped);
      // a statement that is really about this repo goes to project, pending.
      const placed = placeUserScoped({ content, projectNames: [path.basename(path.resolve(workspaceRoot || process.cwd()))],
        classified: ['user', 'project'].includes(args.scope)
          ? { scope: args.scope, pending: false, reason: 'explicit' }
          : classifyScope({ content, summary: args.summary }) });
      content = placed.content;
      const classified = placed;
      const scope = current.scopes[classified.scope] || current.scopes.user;
      const category = ['preference', 'decision', 'domain', 'experience'].includes(args.kind) ? args.kind : 'preference';
      const saved = current.writer.save({
        scope, category, content, summary: String(args.summary || ''),
        layer: args.pin === true && !classified.pending ? 'L0' : 'L1',
        status: classified.pending ? 'candidate' : 'active', scopePending: classified.pending,
        source: { kind: 'user', ref: 'save_memory' }
      });
      kickMemoryWorker(current);
      return { ok: true, fact_id: saved.factId, scope: scope.type, pending_scope: classified.pending };
    },
    forget_memory: async (args = {}) => {
      const current = engine();
      const removed = current.writer.remove({ factId: String(args.id || ''), reason: 'forget_memory' });
      kickMemoryWorker(current);
      return { ok: true, fact_id: removed.factId, removed: 1 };
    }
  };

  const list = (result, empty) => (result?.items?.length
    ? result.items.map((item) => `${item.fact_id} [${item.scope}/${item.category} v${item.version}]${disputedTag(item)} ${item.content}`).join('\n')
    : empty);
  const formatters = {
    memory_search: (result) => list(result, `No memory matched "${result?.query || ''}".`),
    session_search: (result) => list(result, `No session record matched "${result?.query || ''}".`),
    memory_read: (result) => {
      if (Array.isArray(result?.versions)) {
        return result.versions.length ? result.versions.map((item) => `v${item.version} ${item.content}`).join('\n') : 'Not found.';
      }
      return result?.item ? `${result.item.fact_id} [${result.item.scope}/${result.item.category} v${result.item.version}]${disputedTag(result.item)} ${result.item.content}` : 'Not found.';
    },
    save_memory: (result) => result?.pending_scope
      ? `saved ${result.fact_id} as a candidate; ask the user whether it is personal or project-specific.`
      : `saved ${result?.fact_id} (${result?.scope})`,
    forget_memory: (result) => `deleted ${result?.fact_id}`
  };

  return { definitions: SQLITE_MEMORY_TOOL_DEFINITIONS, handlers, formatters };
}

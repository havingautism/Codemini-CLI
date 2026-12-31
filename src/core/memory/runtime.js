// Shared entry points for chat, `codemini run`, session review, and memory tools.
// Every helper re-reads through the access layer; nothing here caches
// memory content except the per-session frozen L0 snapshot, which is
// re-validated against the latest state every turn (planSnapshotRefresh).

import path from 'node:path';
import { createSqliteMemoryEngine, getRuntimeMemoryEngine as getBaseEngine, recordMemoryUse } from './index.js';
import { buildCoreSnapshot, planSnapshotRefresh, scopeLabel } from './core-snapshot.js';
import { buildExtractionMessages, buildReconcileMessages, buildReflectionMessages, toAdmissionCandidates, toDisputes } from './prompts.js';
import { contentHash } from './text.js';
import { redactSecretValues } from '../memory-policy.js';
import { expandMemoryQuery } from '../memory-query-expansion.js';
import { aliasMessages } from './index-aliases.js';
import { classifyScope, placeUserScoped } from './admission.js';

/**
 * Engine for the current workspace with LLM worker hooks bound, so whichever
 * caller ends up draining the queue can run extraction jobs.
 */
export function getRuntimeMemoryEngine({ config, workspaceRoot, complete } = {}) {
  const base = getBaseEngine({ config, workspaceRoot });
  if (!base) return null;
  return createSqliteMemoryEngine({ config, store: base.store, workspaceRoot,
    ...createLlmWorkerHooks({ config, complete, projectDir: workspaceRoot }) });
}

export const SQLITE_MEMORY_GUIDE = 'Memory: <core_memory> lists pinned facts by id. Use memory_search / memory_read for anything else and cite fact ids; session_search finds raw past-session evidence. When a (this project) memory and a (personal) memory disagree, follow the project one for work in this project. Use the direct save_memory tool for explicit durable memory requests (including project conventions or preferences); never secrets. Do not substitute workspace files or external memory services. Only report saved after success. When the user asks you to forget something, call forget_memory with its fact id.';

const migrationRuns = new Map();

/**
 * First use per project (and per process): import the legacy memory store,
 * once, with a backup. Idempotent; the mem_meta marker only saves rescans.
 * Disable with memory.sqlite.auto_migrate = false and run `codemini memory migrate`.
 */
export async function prepareSqliteMemory({ config, workspaceRoot }) {
  if (config?.memory?.enabled === false || config?.memory?.sqlite?.auto_migrate === false) return null;
  const engine = getRuntimeMemoryEngine({ config, workspaceRoot });
  if (!engine) return null;
  // Recheck stores upgraded after switching back to the retired engine.
  const marker = `auto_migrated:single_engine:${engine.scopes.project?.id || 'user-only'}`;
  const key = `${engine.store.filePath}|${marker}`;
  if (!migrationRuns.has(key)) {
    migrationRuns.set(key, (async () => {
      if (engine.store.db.prepare('SELECT 1 FROM mem_meta WHERE key = ?').get(marker)) return { skipped: 'done' };
      const { migrateLegacyMemoryStore } = await import('./migrate-legacy.js');
      const report = await migrateLegacyMemoryStore(engine, { workspaceRoot });
      engine.store.db.prepare('INSERT OR REPLACE INTO mem_meta(key, value) VALUES (?, ?)')
        .run(marker, JSON.stringify({ at: engine.store.now(), migrated: report.migrated, linked: report.linked }));
      if (report.migrated) kickMemoryWorker(engine);
      return report;
    })().catch((error) => ({ error: String(error?.message || error) })));
  }
  return migrationRuns.get(key);
}

function coreTokens(config) {
  return Number(config?.memory?.bootstrap?.max_tokens ?? 600);
}

/** L0 block for the system prompt plus what was frozen into it. */
export function composeSqliteCoreSnapshot({ config, workspaceRoot }) {
  const engine = getRuntimeMemoryEngine({ config, workspaceRoot });
  if (!engine) return { text: '', frozen: null };
  const snapshot = buildCoreSnapshot(engine.access, { maxTokens: coreTokens(config) });
  return { text: snapshot.text, frozen: { facts: snapshot.facts, digest: snapshot.digest } };
}

/**
 * Per turn: keep the frozen prefix byte-identical when possible.
 * keep    -> nothing to add
 * correct -> corrections ride in the volatile user tail
 * rebuild -> a frozen fact was deleted or revoked; it must leave the prefix
 */
export function refreshSqliteCoreSnapshot({ config, workspaceRoot, frozen }) {
  const engine = getRuntimeMemoryEngine({ config, workspaceRoot });
  if (!engine) return { action: 'keep', corrections: '' };
  const plan = planSnapshotRefresh(engine.access, frozen || { facts: [] });
  if (plan.action !== 'rebuild') return plan;
  const rebuilt = composeSqliteCoreSnapshot({ config, workspaceRoot });
  return { ...plan, text: rebuilt.text, frozen: rebuilt.frozen };
}

/**
 * Per-turn recall (sqlite engine): BM25 over L1 facts for the user's message,
 * through the access layer (latest grants/tombstones), into the volatile user
 * tail. L0 is already in the frozen prefix and is not repeated. Without this
 * the model had to decide to call memory_search, and in the DeepSeek e2e run
 * it never did for "how do I run the tests here?".
 */
export function recallSqliteMemory({ config, workspaceRoot, query, frozen }) {
  if (config?.memory?.retrieval?.enabled === false) return null;
  const text = String(query || '').trim();
  if (!text) return null;
  const engine = getRuntimeMemoryEngine({ config, workspaceRoot });
  if (!engine) return null;
  const k = Math.max(1, Math.min(10, Number(config?.memory?.retrieval?.turn_top_k || 5)));
  const multi = /[、,，;；\n]|[?？].+|分别|以及|同时|和|与|还有|哪些|列出|\b(?:and|both|list|all|compare)\b/i.test(text);
  const limit = multi ? k : Math.min(2, k);
  const maxChars = Math.max(320, Number(config?.memory?.retrieval?.max_tokens || 1000) * 4);
  const skip = new Set((frozen?.facts || []).map((fact) => fact.factId || fact.id));
  const aliases = config?.memory?.retrieval?.query_expansion === false
    ? '' : expandMemoryQuery(text, { aliasesOnly: true });
  const hits = engine.access.search(aliases ? `${text} ${aliases}` : text, {
    k: k + skip.size, layers: ['L1'], turn: true, originalQuery: text,
  })
    .filter((hit) => !skip.has(hit.factId));
  if (!hits.length) return null;
  const top = Number(hits[0].score) || 0;
  const lines = [];
  const retrieved = [];
  let used = 0;
  for (const hit of hits.slice(0, k)) {
    if (retrieved.length >= limit) break;
    if (top > 0 && Number(hit.score) < top * 0.35) break;
    const flag = hit.disputed ? `[DISPUTED: ${hit.disputeNote || 'contradicted by repo files'}] ` : '';
    const line = `- [${hit.factId}] ${scopeLabel(hit)}${flag}${String(hit.content).replace(/\s+/g, ' ').trim()}`;
    if (used + line.length > maxChars) continue;
    lines.push(line);
    retrieved.push({
      id: hit.factId,
      scope: hit.scope.type,
      kind: hit.category,
      summary: String(hit.summary || hit.content).replace(/\s+/g, ' ').trim().slice(0, 120),
      score: hit.score,
    });
    used += line.length;
  }
  if (!lines.length) return null;
  return {
    text: [
      '<retrieved_memory>',
      'Stored memories that may be relevant (cite the id if you use one). Personal entries apply in every project; a this-project entry wins when they conflict:',
      ...lines,
      '</retrieved_memory>',
    ].join('\n'),
    inject: { mode: 'turn', query, retrieved },
  };
}

const FACT_ID = /\bm_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g;

/**
 * After a turn: fact ids the reply cites (L0, recalled or searched memory)
 * count as used. Only facts this principal can read are bumped.
 */
export function recordSqliteMemoryCitations({ config, workspaceRoot, text }) {
  const ids = [...new Set(String(text || '').match(FACT_ID) || [])];
  if (!ids.length) return 0;
  const engine = getRuntimeMemoryEngine({ config, workspaceRoot });
  if (!engine) return 0;
  const readable = ids.filter((id) => engine.access.read(id, { includeCandidates: false }));
  return recordMemoryUse(engine.store, readable);
}

const draining = new WeakMap();

/** Run the worker in the background, single-flight per database. Never awaited by a turn. */
export function kickMemoryWorker(engine, { delayMs = 0, keepAlive = false } = {}) {
  if (!engine) return null;
  const store = engine.store;
  // Several workspaces can share one DB. Keep the scoped hook for each
  // pending workspace instead of running all follow-ups as the first one.
  const key = engine.scopes?.project?.id || '';
  const current = draining.get(store);
  if (current) { current.pending.set(key, engine); return current.promise; }
  const state = { pending: new Map([[key, engine]]), promise: null };
  state.promise = new Promise((resolve) => {
    const timer = setTimeout(async () => {
      let results = [];
      try {
        while (state.pending.size) {
          const [scope, next] = state.pending.entries().next().value;
          state.pending.delete(scope);
          results = results.concat(await next.worker.drain());
        }
      } catch { /* jobs carry their own retry state */ }
      draining.delete(store);
      resolve(results);
    }, delayMs);
    if (!keepAlive) timer.unref?.();
  });
  draining.set(store, state);
  return state.promise;
}

/**
 * Manual Dream (chat action `dream`, TUI /dream, Web "Dream"): run the worker's
 * Dream stages now and report what they did, in the shape the Dream dialog
 * already shows (promotions / rejections / archives / maintenance). There is no
 * inbox to screen: new facts arrive through extract jobs. A manual run asks for
 * a fresh reconciliation, so the once-per-interval guard is cleared first.
 */
export async function runSqliteDream({ config, workspaceRoot, complete } = {}) {
  const base = { ok: true, dryRun: false, timestamp: new Date().toISOString(), candidatesGenerated: 0,
    promotions: [], rejections: [], archives: [], maintenance: [], jobs: {} };
  const engine = config?.memory?.enabled === false ? null : getRuntimeMemoryEngine({ config, workspaceRoot, complete });
  if (!engine) return { ...base, skipped: true, reason: 'disabled', message: 'Memory is off.' };
  engine.store.db.prepare("DELETE FROM mem_meta WHERE key LIKE 'reconciled:%'").run();
  const results = (await kickMemoryWorker(engine, { keepAlive: true })) || [];
  for (const entry of results) {
    base.jobs[entry.job] = (base.jobs[entry.job] || 0) + 1;
    const out = entry.result || {};
    const list = (value) => (Array.isArray(value) ? value : []);
    if (!entry.ok) base.maintenance.push({ kind: entry.job, error: entry.error });
    if (entry.job === 'extract') base.candidatesGenerated += list(out.written).length;
    for (const id of list(out.promoted)) base.promotions.push({ factId: id, action: 'promoted to L0' });
    if (entry.job === 'reflect' && out.verdict === 'verify') base.promotions.push({ jobId: entry.jobId, action: 'verified' });
    if (entry.job === 'reflect' && out.verdict === 'reject') base.rejections.push({ jobId: entry.jobId, reason: 'rejected by reflection' });
    for (const id of list(out.merged)) base.archives.push({ factId: id, reason: 'merged duplicate' });
    for (const id of list(out.superseded)) base.archives.push({ factId: id, reason: 'superseded by a newer fact' });
    for (const id of list(out.demoted)) base.maintenance.push({ kind: 'demoted', factId: id });
    for (const id of list(out.disputed)) base.maintenance.push({ kind: 'disputed', factId: id });
  }
  base.message = `Dream ran ${results.length} job(s): ${base.promotions.length} promoted, ${base.rejections.length} filtered, ${base.archives.length} archived, ${base.maintenance.length} maintained.`;
  return base;
}

const FORK_CATEGORY = { preference: 'preference', convention: 'decision', decision: 'decision', domain: 'domain',
  note: 'domain', lesson: 'experience', experience: 'experience' };

/**
 * Fork branches stage save_memory proposals (candidate_writes) and hand them to
 * the parent when the forks join. They used to land in the legacy Dream inbox.
 * Now each proposal becomes a `candidate` fact in the SQLite memory DB, so the
 * worker's reflect stage verifies it against evidence before it is retrievable.
 * Proposals are deduplicated by scope + normalized text; reruns are idempotent.
 */
export function commitForkMemoryCandidates({ candidates = [], sessionId = '', config, workspaceRoot } = {}) {
  const engine = getRuntimeMemoryEngine({ config, workspaceRoot });
  if (!engine) return { joined: 0, stored: 0, entries: [], skipped: 'engine-off' };
  const projectName = path.basename(path.resolve(workspaceRoot || process.cwd()));
  const groups = new Map();
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    const content = String(candidate?.content || candidate?.summary || '').trim();
    if (!content) continue;
    const hint = candidate.scope === 'project' ? 'project' : candidate.scope === 'user' ? 'user' : '';
    const category = FORK_CATEGORY[String(candidate.kind || '').toLowerCase()] || 'preference';
    const placed = placeUserScoped({ content, projectNames: [projectName], category,
      classified: hint === 'project' ? { scope: 'project', pending: false, reason: 'explicit' } : classifyScope({ content, category, scopeHint: hint }) });
    const scope = engine.scopes[placed.scope] || engine.scopes.user;
    if (!scope) continue;
    const key = `${scope.type}:${contentHash(placed.content.toLowerCase())}`;
    const group = groups.get(key) || { content: placed.content, scope, category, pending: placed.pending, branches: new Set(), roles: new Set() };
    if (candidate.sourceBranchId) group.branches.add(String(candidate.sourceBranchId));
    if (candidate.agentRole) group.roles.add(String(candidate.agentRole));
    groups.set(key, group);
  }
  const entries = [];
  for (const [key, group] of groups) {
    try {
      const saved = engine.writer.save({
        idempotencyKey: `fork-join:${sessionId}:${contentHash(key).slice(0, 24)}`,
        scope: group.scope, category: group.category, content: group.content,
        status: 'candidate', scopePending: group.pending,
        source: { kind: 'fork', ref: sessionId },
        evidence: [{ kind: 'fork', ref: sessionId, sourceBranchIds: [...group.branches], agentRoles: [...group.roles] }]
      });
      entries.push({ factId: saved.factId, scope: group.scope.type });
    } catch { /* sensitive or tombstoned: never stored */ }
  }
  if (entries.length) kickMemoryWorker(engine);
  return { joined: groups.size, stored: entries.length, entries };
}

/**
 * The explicit Capture action (Web input bar, TUI). It used to write to the
 * legacy Dream inbox; it now stores an active fact in the SQLite memory DB,
 * with the same scope rules as save_memory.
 */
export function captureExplicitMemory({ summary = '', details = '', scope = '', config, workspaceRoot } = {}) {
  const engine = getRuntimeMemoryEngine({ config, workspaceRoot });
  if (!engine) return { skipped: true, reason: 'engine-off' };
  const text = String(details || '').trim() || String(summary || '').trim();
  if (!text) throw new Error('Capture needs a summary');
  const hint = scope === 'project' || scope === 'user' ? scope : '';
  const placed = placeUserScoped({ content: text, projectNames: [path.basename(path.resolve(workspaceRoot || process.cwd()))],
    classified: hint ? { scope: hint, pending: false, reason: 'explicit' } : classifyScope({ content: text }) });
  const target = engine.scopes[placed.scope] || engine.scopes.user;
  const saved = engine.writer.save({ scope: target, category: 'preference', content: placed.content,
    summary: String(summary || '').slice(0, 200), status: placed.pending ? 'candidate' : 'active', scopePending: placed.pending,
    source: { kind: 'user', ref: 'capture' } });
  kickMemoryWorker(engine);
  return { factId: saved.factId, scope: target.type, pending_scope: placed.pending };
}

function llmCaller(config, complete) {
  return async (messages, { maxTokens, bounded = false } = {}) => {
    const { resolveAuxiliaryModel } = await import('../model-settings.js');
    const call = complete || (await import('../provider/index.js')).createChatCompletion;
    const modelOptions = resolveAuxiliaryModel(config);
    const result = await call({
      sdkProvider: config?.sdk?.provider,
      baseUrl: config?.gateway?.base_url,
      apiKey: config?.gateway?.api_key,
      timeoutMs: 30000,
      ...modelOptions,
      ...(bounded && { timeoutMs: Math.min(modelOptions.timeoutMs || 30000, 30000), maxRetries: 0 }),
      messages,
      temperature: 0,
      ...(maxTokens ? { maxTokens: Math.min(modelOptions.maxTokens ?? Infinity, maxTokens) } : {})
    });
    const { parseModelJsonObject } = await import('../model-json.js');
    return parseModelJsonObject(result?.text || '');
  };
}

/** Extractor/reviewer bound to the configured auxiliary model (DeepSeek-compatible chat API). */
export function createLlmWorkerHooks({ config, complete, projectDir = '' } = {}) {
  const ask = llmCaller(config, complete);
  const extractor = async (payload) => {
    const parsed = await ask(buildExtractionMessages({ sessionId: payload.sessionId, projectDir, records: payload.records, known: payload.known || [] }));
    if (!parsed) throw new Error('extractor returned invalid JSON');
    return { candidates: toAdmissionCandidates(parsed, payload), disputes: toDisputes(parsed, payload) };
  };
  const reviewer = config?.memory?.sqlite?.llm_reflection === true
    ? async (row) => (await ask(buildReflectionMessages(row)))?.verdict || null
    : null;
  // Dream reconciliation: one bounded call per scope per maintenance interval,
  // and none when nothing changed. Opt out with memory.sqlite.llm_reconcile: false.
  const reconciler = config?.memory?.sqlite?.llm_reconcile === false
    ? null
    : async ({ scope, facts }) => {
      const parsed = await ask(buildReconcileMessages({ scope, facts }), { maxTokens: 800 });
      if (!parsed) throw new Error('reconciler returned invalid JSON');
      return parsed;
    };
  const aliasGenerator = config?.memory?.background_review?.enabled === true
    && config.memory.sqlite?.llm_index_aliases !== false && config.memory.retrieval?.enabled !== false
    && config.memory.retrieval?.query_expansion !== false
    // Automatic thinking shares the output budget with the JSON response.
    ? facts => ask(aliasMessages(facts), { maxTokens: 3072, bounded: true })
    : null;
  return { extractor, reviewer, reconciler, aliasGenerator };
}

/**
 * Session review for the sqlite engine (replaces the legacy inbox capture):
 * 1. user/tool messages land as L2 raw records in the project scope (session_search evidence)
 * 2. one extraction job is queued with both scopes offered; admission classifies each candidate
 * 3. the worker drains in the background
 * Idempotent per message content: re-reviewing the same session writes nothing new.
 */
export async function reviewSessionIntoSqlite({ session, messages, config, complete, workspaceRoot }) {
  const root = workspaceRoot || session?.projectDir || process.cwd();
  const engine = getRuntimeMemoryEngine({ config, workspaceRoot: root, complete });
  if (!engine) return { skipped: true, reason: 'engine-off' };
  const records = [];
  let stored = 0;
  messages.forEach((message, index) => {
    const text = String(message?.content || '').trim();
    // Secret values never enter memory.sqlite (job payloads are kept) nor the extractor prompt.
    const record = { index, role: message.role, text: redactSecretValues(text).slice(0, 2000) };
    if (message.role !== 'assistant' && text.length >= 12 && engine.scopes.project) {
      try {
        const saved = engine.writer.save({
          idempotencyKey: `l2:${session.id}:${index}:${contentHash(text)}`,
          scope: engine.scopes.project, category: 'raw', layer: 'L2', content: record.text,
          summary: `${message.role} #${index}`, epistemic: 'fact', confidence: 1,
          source: { kind: 'session', ref: `${session.id}#${index}` }
        });
        record.factId = saved.factId;
        if (!saved.replayed) stored += 1;
      } catch { /* sensitive or tombstoned: never stored, never cited */ }
    }
    records.push(record);
  });
  // Incremental: only messages after the last reviewed one go to the model,
  // with two earlier ones as context. Re-sending the whole session cost
  // tokens and re-extracted old statements on every turn.
  const cursorKey = `session_review:${session.id}`;
  const reviewed = Number(engine.store.db.prepare('SELECT value FROM mem_meta WHERE key = ?').get(cursorKey)?.value || 0);
  const fresh = records.filter((record) => record.index >= reviewed);
  if (!fresh.length) return { ok: true, sessionId: session.id, stored, queued: false, jobs: 0 };
  const window = records.filter((record) => record.index >= Math.max(0, reviewed - 2));
  const queued = engine.worker.enqueueExtraction({ sessionId: session.id, scopes: engine.scopes, records: window,
    projectNames: [path.basename(path.resolve(root))] });
  if (queued.queued || queued.dedupeKey) {
    engine.store.db.prepare('INSERT OR REPLACE INTO mem_meta(key, value) VALUES (?, ?)').run(cursorKey, String(records.length));
  }
  const results = await kickMemoryWorker(engine);
  return { ok: true, sessionId: session.id, stored, queued: queued.queued, jobs: Array.isArray(results) ? results.length : 0 };
}

// Memory Worker (diagram blocks 3 and 5): persistent queue in SQLite,
// incremental event cursor, transactional commit per job, retry with backoff,
// provenance kept in mem_lineage, and no feedback loops (dreaming stages never
// emit the add/update events that schedule dreaming).
//
// Every job is split into an async prepare (LLM calls, outside any
// transaction) and a sync commit that re-verifies version, deletion and
// authorization against the latest state before writing.

import { isSensitiveMemoryContent, normalizeMemoryText, redactSecretValues } from '../memory-policy.js';
import { AUTHORIZED_FACT_SQL, createMemoryAccess } from './access.js';
import { admitCandidates, normalizeUserScopeContent } from './admission.js';
import { freshRead, sql, writeTx } from './db.js';
import { contentHash } from './text.js';
import { indexMemoryAliases } from './index-aliases.js';
import { appendEvent, insertFact, insertVersion, isTombstonedAnywhere, recordConfirmations, scopeHasPurpose } from './writer.js';

const DREAM_KINDS = new Set(['consolidate', 'promote_demote', 'reflect', 'reconcile']);

function scopeKey(scope) {
  return `${scope.type}:${scope.id}`;
}

function enqueue(store, { kind, dedupeKey, factId = null, vid = null, payload = {}, origin, tx, maxAttempts = 5, runAt = 0 }) {
  return Number(sql(store, `INSERT OR IGNORE INTO mem_jobs(kind, dedupe_key, fact_id, vid, payload_json, origin, status,
      max_attempts, next_run_ms, created_tx)
    VALUES (:kind, :dedupeKey, :factId, :vid, :payload, :origin, 'pending', :maxAttempts, :runAt, :tx)`)
    .run({ kind, dedupeKey, factId, vid, payload: JSON.stringify(payload), origin, maxAttempts, runAt, tx }).changes || 0);
}

function enqueueScopeJob(store, { kind, scope, origin, tx, seq }) {
  const pending = sql(store, `SELECT 1 FROM mem_jobs WHERE kind = :kind AND status = 'pending'
    AND json_extract(payload_json, '$.scope') = :scope`).get({ kind, scope: scopeKey(scope) });
  if (pending) return 0;
  return enqueue(store, { kind, dedupeKey: `${kind}:${scopeKey(scope)}:${seq}`, payload: { scope: scopeKey(scope) }, origin, tx });
}

function parseScope(value) {
  const index = String(value).indexOf(':');
  return { type: value.slice(0, index), id: value.slice(index + 1) };
}

// BM25 has no synonyms (no vectors by design): index each fact's kind and
// scope as words too, so "my personal preferences" or "what did we decide"
// reach facts that never use those words.
const FACET_WORDS = {
  preference: 'preference preferences prefer prefers like style habit 偏好 习惯',
  decision: 'decision decisions decided decide chose choice 决定 决策',
  domain: 'fact facts convention conventions setup 约定 事实',
  experience: 'experience lesson lessons learned pitfall 经验 教训',
  'scope:user': 'personal my me user 个人 我',
  'scope:project': 'project repo repository codebase 项目 仓库'
};

function currentVersionRow(store, vid) {
  return sql(store, `SELECT v.*, f.status, f.scope_type, f.scope_id, f.layer, f.scope_pending, f.category FROM mem_versions v
    JOIN mem_facts f ON f.fact_id = v.fact_id WHERE v.vid = :vid`).get({ vid });
}

function isLive(row) {
  return row && row.tx_to == null && (row.status === 'active' || row.status === 'candidate');
}

function deindexVid(store, vid) {
  sql(store, 'DELETE FROM mem_alias_fts WHERE rowid = :vid').run({ vid });
  const state = sql(store, 'SELECT fts FROM mem_index_state WHERE vid = :vid').get({ vid });
  if (!state) return false;
  if (state.fts) {
    const row = sql(store, 'SELECT search_text FROM mem_versions WHERE vid = :vid').get({ vid });
    sql(store, "INSERT INTO mem_fts(mem_fts, rowid, search_text) VALUES ('delete', :vid, :text)")
      .run({ vid, text: row?.search_text || '' });
  }
  sql(store, 'DELETE FROM mem_index_state WHERE vid = :vid').run({ vid });
  return true;
}

/** Stored L0/L1 facts in the offered scopes that look related to the session (BM25, consolidation purpose). */
function relatedFacts(access, payload) {
  const scopes = Object.values(payload?.scopes || {}).map(parseScope);
  const text = (payload?.records || []).filter((record) => record.role !== 'assistant')
    .map((record) => record.text).join(' ').slice(0, 4000);
  if (!scopes.length || !text) return [];
  return access.search(text, { scopes, k: 12, purpose: 'consolidation', includeCandidates: true })
    .map(({ factId, scope, content }) => ({ id: factId, scope: scope.type, content }));
}

function redactExtractionRecords(records) {
  return (Array.isArray(records) ? records : []).map((record) => typeof record?.text === 'string'
    ? { ...record, text: redactSecretValues(record.text) }
    : record);
}

/** Re-check at commit: the linked fact must still be live and inside an offered scope. */
function liveLinkTarget(store, factId, scopes) {
  const row = sql(store, `SELECT f.*, v.vid, v.content_hash, v.valid_from_ms, v.tx_from AS version_tx FROM mem_facts f
    JOIN mem_versions v ON v.fact_id = f.fact_id AND v.tx_to IS NULL AND v.valid_to_ms IS NULL
    WHERE f.fact_id = :id AND f.status IN ('active','candidate') AND f.layer IN ('L0','L1')`).get({ id: factId });
  if (!row) return null;
  return scopes.some((scope) => scope.type === row.scope_type && String(scope.id) === String(row.scope_id)) ? row : null;
}

/** Worker-side supersede: the old version stays in history, valid until now. */
function reviseFact(store, { fact, candidate, tx, at }) {
  sql(store, 'UPDATE mem_versions SET tx_to = :tx WHERE vid = :vid').run({ tx, vid: fact.vid });
  if (Number(fact.valid_from_ms) < at) {
    sql(store, `INSERT INTO mem_versions(fact_id, version, content, summary, search_text, epistemic, confidence,
        source_kind, source_ref, evidence_json, content_hash, valid_from_ms, valid_to_ms, tx_from, supersedes_vid)
      SELECT fact_id, version, content, summary, search_text, epistemic, confidence, source_kind, source_ref,
        evidence_json, content_hash, valid_from_ms, :validTo, :tx, supersedes_vid FROM mem_versions WHERE vid = :vid`)
      .run({ validTo: at, tx, vid: fact.vid });
  }
  const version = Number(fact.current_version) + 1;
  const vid = insertVersion(store, { factId: fact.fact_id, version, content: candidate.content, summary: candidate.summary,
    epistemic: candidate.epistemic, confidence: candidate.confidence, source: candidate.source, evidence: candidate.evidence,
    validFromMs: at, tx, supersedesVid: fact.vid });
  sql(store, `UPDATE mem_facts SET revision = revision + 1, current_version = :version, updated_tx = :tx,
    disputed = 0, dispute_note = '',
    semantic_key = CASE WHEN semantic_key = '' THEN :key ELSE semantic_key END WHERE fact_id = :id`)
    .run({ version, tx, id: fact.fact_id, key: candidate.semanticKey || '' });
  appendEvent(store, { kind: 'supersede', factId: fact.fact_id, vid: fact.vid, origin: 'worker', tx });
  appendEvent(store, { kind: 'update', factId: fact.fact_id, vid, origin: 'worker', tx });
}

/**
 * Repo files read in the session contradict a stored project fact: flag it
 * (kept, out of L0, marked in search). Only a tool_result (what the files
 * actually say) can dispute, only project facts, re-checked at commit.
 */
function markDisputes(store, disputes, scopes, tx) {
  const marked = [];
  for (const dispute of disputes) {
    const evidence = (dispute?.evidence || []).filter((item) => item?.kind === 'tool_result');
    if (!evidence.length) continue;
    const target = liveLinkTarget(store, String(dispute.id || ''), scopes);
    if (!target || target.scope_type !== 'project' || Number(target.disputed) === 1) continue;
    const note = `${String(dispute.reason || 'contradicted by repo files').replace(/\s+/g, ' ').slice(0, 160)} (${evidence[0].ref})`;
    sql(store, 'UPDATE mem_facts SET disputed = 1, dispute_note = :note, updated_tx = :tx WHERE fact_id = :id')
      .run({ note, tx, id: target.fact_id });
    appendEvent(store, { kind: 'dispute', factId: target.fact_id, vid: target.vid, origin: 'worker', tx });
    marked.push(target.fact_id);
  }
  return marked;
}

/**
 * Active facts of one scope for reconciliation, bounded (count and chars) so
 * the LLM call stays small. Refs are short aliases (m1, m2, ...): the model
 * never sees or invents fact ids. Facts denied for consolidation are skipped.
 */
function reconcileSnapshot(store, scope, { maxFacts, maxChars, maxFactChars = 400 }) {
  const rows = sql(store, `SELECT f.fact_id, f.category, f.layer, f.pinned, f.disputed, f.created_tx, v.vid, v.content
    FROM mem_facts f JOIN mem_versions v ON v.fact_id = f.fact_id AND v.tx_to IS NULL AND v.valid_to_ms IS NULL
    WHERE f.scope_type = :type AND f.scope_id = :id AND f.status = 'active' AND f.layer IN ('L0','L1')
      AND NOT EXISTS (SELECT 1 FROM mem_purpose_grants d WHERE d.fact_id = f.fact_id AND d.purpose = 'consolidation'
        AND d.effect = 'deny' AND d.revoked_tx IS NULL)
    ORDER BY CASE f.layer WHEN 'L0' THEN 0 ELSE 1 END, f.updated_tx DESC, f.fact_id`).all({ type: scope.type, id: scope.id });
  const facts = [];
  let chars = 0;
  for (const row of rows) {
    if (facts.length >= maxFacts) break;
    const content = String(row.content).slice(0, maxFactChars);
    if (chars + content.length > maxChars) break;
    chars += content.length;
    facts.push({ ref: `m${facts.length + 1}`, factId: row.fact_id, vid: Number(row.vid), category: row.category,
      layer: row.layer, pinned: Number(row.pinned) === 1, disputed: Number(row.disputed) === 1,
      createdTx: Number(row.created_tx), content });
  }
  return facts;
}

/** Fingerprint of a scope's live facts: nothing changed => no LLM call. */
function reconcileSignature(store, scope) {
  const rows = sql(store, `SELECT f.fact_id, v.vid, f.disputed FROM mem_facts f
    JOIN mem_versions v ON v.fact_id = f.fact_id AND v.tx_to IS NULL AND v.valid_to_ms IS NULL
    WHERE f.scope_type = :type AND f.scope_id = :id AND f.status = 'active' AND f.layer IN ('L0','L1')
    ORDER BY f.fact_id`).all({ type: scope.type, id: scope.id });
  return contentHash(rows.map((row) => `${row.fact_id}:${row.vid}:${row.disputed}`).join('|'));
}

const STOP_WORDS = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'user', 'from', 'are', 'was', 'has', 'have',
  'wants', 'want', 'prefers', 'prefer', 'likes', 'like', 'should', 'into', 'their', 'they', 'you', 'your']);

function topicTokens(text) {
  const lower = String(text || '').toLowerCase();
  const words = (lower.match(/[a-z0-9][a-z0-9_-]{2,}/g) || []).filter((word) => !STOP_WORDS.has(word));
  const cjk = (lower.match(/[\u4e00-\u9fff]+/g) || []).flatMap((run) => [...run].slice(0, -1).map((ch, i) => ch + run[i + 1]));
  return new Set([...words, ...cjk]);
}

function similarity(a, b) {
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return shared / (a.size + b.size - shared);
}

/**
 * Tombstones match exact text and semantic keys; an old session re-read
 * by the extractor tends to come back as a paraphrase ("prefers" ->
 * "wants"). Evidence older than a delete cannot re-create a fact that reads
 * like the deleted one; anything the user says after the delete can.
 */
function paraphrasesDeletedBefore(store, scopes, content, evidenceTx) {
  if (evidenceTx == null || !scopes.length) return false;
  const params = { tx: evidenceTx };
  const clauses = scopes.map((scope, index) => {
    params[`t${index}`] = scope.type; params[`i${index}`] = String(scope.id);
    return `(f.scope_type = :t${index} AND f.scope_id = :i${index})`;
  });
  const deleted = sql(store, `SELECT v.content FROM mem_facts f JOIN mem_versions v ON v.fact_id = f.fact_id
    WHERE f.status = 'deleted' AND f.layer <> 'L2' AND f.updated_tx > :tx AND (${clauses.join(' OR ')})
    ORDER BY f.updated_tx DESC LIMIT 200`).all(params);
  const mine = topicTokens(content);
  return deleted.some((row) => similarity(mine, topicTokens(row.content)) >= 0.6);
}

export function createMemoryWorker(store, {
  principal = 'user:local',
  extractor = null,
  reviewer = null,
  reconciler = null,
  aliasGenerator = null,
  scopes = [],
  backoffMs = (attempt) => Math.min(60_000, 500 * 2 ** attempt),
  leaseMs = 60_000,
  coreLimit = 12,
  promoteConfirmations = 2,
  promoteUses = 3,
  maintenanceIntervalMs = 6 * 3_600_000,
  demoteBelow = 0.2,
  halfLifeDays = 90,
  reconcileMaxFacts = 40,
  reconcileMaxChars = 6000,
  cursorName = 'dream'
} = {}) {
  const access = createMemoryAccess(store, { principal });
  const canConsolidate = (factId) => Boolean(sql(store, `SELECT 1 FROM mem_facts f
    WHERE f.fact_id = :factId AND ${AUTHORIZED_FACT_SQL}`).get({ factId, principal, purpose: 'consolidation' }));

  /** Turn new change events into jobs; cursor advance commits with the jobs. */
  function pump({ batch = 500 } = {}) {
    return writeTx(store, 'worker', ({ tx }) => {
      const last = Number(sql(store, 'SELECT last_seq FROM mem_cursors WHERE name = :name').get({ name: cursorName })?.last_seq || 0);
      const events = sql(store, `SELECT e.*, f.scope_type, f.scope_id, f.status AS fact_status FROM mem_events e
        LEFT JOIN mem_facts f ON f.fact_id = e.fact_id WHERE e.seq > :last ORDER BY e.seq LIMIT :batch`)
        .all({ last, batch });
      let created = 0;
      for (const event of events) {
        const seq = Number(event.seq);
        if ((event.kind === 'add' || event.kind === 'update') && event.vid != null) {
          created += enqueue(store, { kind: 'index', dedupeKey: `index:${event.vid}`, factId: event.fact_id, vid: event.vid, origin: event.origin, tx });
        }
        if (['supersede', 'delete', 'invalidate'].includes(event.kind) && event.vid != null) {
          created += enqueue(store, { kind: 'deindex', dedupeKey: `deindex:${event.vid}`, factId: event.fact_id, vid: event.vid, origin: event.origin, tx });
        }
        // Feedback-loop guard: only content events (add/update) wake the
        // dreaming stages, and the dreaming stages themselves only ever emit
        // invalidate/verify/promote/demote. Their output can't re-trigger them.
        if (!event.fact_id || !event.scope_type) continue;
        // A confirmation or a verified candidate can make a fact eligible for
        // L0; without this wake-up promotion waited for an unrelated write.
        if (event.kind === 'confirm' || event.kind === 'verify') {
          created += enqueueScopeJob(store, { kind: 'promote_demote', scope: { type: event.scope_type, id: event.scope_id }, origin: 'worker', tx, seq });
          continue;
        }
        if (event.kind !== 'add' && event.kind !== 'update') continue;
        const scope = { type: event.scope_type, id: event.scope_id };
        created += enqueueScopeJob(store, { kind: 'consolidate', scope, origin: 'worker', tx, seq });
        created += enqueueScopeJob(store, { kind: 'promote_demote', scope, origin: 'worker', tx, seq });
        if (event.fact_status === 'candidate') {
          created += enqueue(store, { kind: 'reflect', dedupeKey: `reflect:${event.vid}`, factId: event.fact_id, vid: event.vid, origin: 'worker', tx });
        }
      }
      if (events.length) {
        sql(store, `INSERT INTO mem_cursors(name, last_seq) VALUES (:name, :seq)
          ON CONFLICT(name) DO UPDATE SET last_seq = excluded.last_seq`).run({ name: cursorName, seq: Number(events.at(-1).seq) });
      }
      return { events: events.length, jobs: created };
    });
  }

  /**
   * Session extraction into the user and/or project scope. Admission picks the
   * scope per candidate; a scope that does not grant cross_session use is
   * simply not offered.
   */
  function enqueueExtraction({ sessionId, scopes = {}, records, projectNames = [] }) {
    return writeTx(store, 'worker', ({ tx }) => {
      const offered = {};
      for (const name of ['user', 'project']) {
        if (scopes[name] && scopeHasPurpose(store, scopes[name], 'cross_session')) offered[name] = scopeKey(scopes[name]);
      }
      if (!Object.keys(offered).length) return { queued: false, reason: 'not_authorized' };
      const sanitized = redactExtractionRecords(records);
      const key = `extract:${sessionId}:${contentHash(JSON.stringify(sanitized))}`;
      const queued = enqueue(store, { kind: 'extract', dedupeKey: key, payload: { sessionId, scopes: offered, records: sanitized, projectNames }, origin: 'worker', tx });
      return { queued: queued > 0, dedupeKey: key };
    });
  }

  function claim() {
    return writeTx(store, 'worker', () => {
      const now = store.now();
      const job = sql(store, `SELECT * FROM mem_jobs WHERE (status = 'pending' AND next_run_ms <= :now)
          OR (status = 'running' AND lease_until_ms < :now)
        ORDER BY CASE kind WHEN 'deindex' THEN 0 WHEN 'index' THEN 1 ELSE 2 END, job_id LIMIT 1`).get({ now });
      if (!job) return null;
      sql(store, `UPDATE mem_jobs SET status = 'running', attempts = attempts + 1, lease_until_ms = :lease WHERE job_id = :id`)
        .run({ lease: now + leaseMs, id: job.job_id });
      return { ...job, attempts: Number(job.attempts) + 1, leaseUntil: now + leaseMs, payload: JSON.parse(job.payload_json || '{}') };
    });
  }

  const handlers = {
    index: {
      async prepare() { return {}; },
      commit(job) {
        const row = currentVersionRow(store, job.vid);
        if (!isLive(row)) { deindexVid(store, job.vid); return { skipped: 'stale' }; }
        const state = sql(store, 'SELECT fts FROM mem_index_state WHERE vid = :vid').get({ vid: job.vid });
        if (state?.fts) return { indexed: false, already: true };
        sql(store, 'INSERT INTO mem_fts(rowid, search_text) VALUES (:vid, :text)')
          .run({ vid: job.vid, text: `${row.search_text} ${FACET_WORDS[row.category] || ''} ${FACET_WORDS[`scope:${row.scope_type}`] || ''}` });
        sql(store, `INSERT INTO mem_index_state(vid, fts) VALUES (:vid, 1)
          ON CONFLICT(vid) DO UPDATE SET fts = 1`).run({ vid: job.vid });
        return { indexed: true };
      }
    },
    deindex: {
      async prepare() { return {}; },
      commit(job) { return { removed: deindexVid(store, job.vid) }; }
    },
    extract: {
      async prepare(job) {
        if (typeof extractor !== 'function') return { candidates: [] };
        // Show the extractor what is already stored, so restatements become
        // confirmations and changes become new versions instead of duplicates.
        const payload = { ...job.payload, records: redactExtractionRecords(job.payload.records) };
        const known = relatedFacts(access, payload);
        const out = await extractor({ ...payload, known });
        return Array.isArray(out) ? { candidates: out, disputes: [] }
          : { candidates: out?.candidates || [], disputes: out?.disputes || [] };
      },
      commit(job, prepared, { tx, at }) {
        // Write-time authorization: a revoke between enqueue and now wins.
        const scopes = {};
        for (const [name, value] of Object.entries(job.payload.scopes || {})) {
          const scope = parseScope(value);
          if (scopeHasPurpose(store, scope, 'cross_session')) scopes[name] = scope;
        }
        if (!Object.keys(scopes).length) return { skipped: 'not_authorized' };
        const { admitted, rejected } = admitCandidates(prepared.candidates, { scopes, projectNames: job.payload.projectNames || [] });
        const disputes = (prepared.disputes || []).filter((dispute) => canConsolidate(String(dispute?.id || '')));
        const disputed = markDisputes(store, disputes, Object.values(scopes), tx);
        const written = [];
        const dropped = rejected.map((item) => item.reason);
        for (const candidate of admitted) {
          const scope = candidate.scope;
          const hash = contentHash(candidate.content);
          if (isTombstonedAnywhere(store, Object.values(scopes), hash, candidate.semanticKey)) { dropped.push('tombstoned'); continue; }
          const sources = candidate.evidence.map((item) => item.factId).filter(Boolean);
          const liveSources = sources.filter((id) => sql(store, `SELECT 1 FROM mem_facts WHERE fact_id = :id
            AND status IN ('active','candidate')`).get({ id }));
          if (liveSources.length !== sources.length) { dropped.push('source_deleted'); continue; }
          const evidenceTx = liveSources.length ? Math.max(...liveSources.map((id) => Number(sql(store,
            'SELECT created_tx FROM mem_facts WHERE fact_id = :id').get({ id })?.created_tx || 0))) : null;
          if (paraphrasesDeletedBefore(store, Object.values(scopes), candidate.content, evidenceTx)) { dropped.push('paraphrase_of_deleted'); continue; }
          const linkId = candidate.updates || candidate.sameAs;
          if (linkId && !canConsolidate(linkId)) { dropped.push('target_not_authorized'); continue; }
          const target = linkId ? liveLinkTarget(store, linkId, Object.values(scopes)) : null;
          if (target && candidate.updates && candidate.epistemic === 'fact' && target.content_hash !== hash) {
            // Evidence older than the current belief cannot replace it: a
            // re-extraction of an old session ("call me Captain") must not
            // overwrite what the user said later ("stop calling me Captain").
            if (evidenceTx != null && evidenceTx < Number(target.version_tx)) { dropped.push('evidence_older_than_current'); continue; }
            reviseFact(store, { fact: target, candidate, tx, at });
            recordConfirmations(store, target.fact_id, candidate.evidence, tx);
            written.push(target.fact_id);
            dropped.push('superseded_existing');
            continue;
          }
          const duplicate = target ? { fact_id: target.fact_id } : sql(store, `SELECT f.fact_id FROM mem_facts f JOIN mem_versions v ON v.fact_id = f.fact_id
            AND v.tx_to IS NULL AND v.valid_to_ms IS NULL WHERE f.scope_type = :type AND f.scope_id = :id AND f.status IN ('active','candidate')
            AND v.content_hash = :hash LIMIT 1`).get({ type: scope.type, id: scope.id, hash });
          if (duplicate) {
            // Only independent evidence confirms; re-citing a counted message does not.
            if (recordConfirmations(store, duplicate.fact_id, candidate.evidence, tx) > 0) {
              sql(store, 'UPDATE mem_facts SET confirm_count = confirm_count + 1 WHERE fact_id = :id').run({ id: duplicate.fact_id });
              appendEvent(store, { kind: 'confirm', factId: duplicate.fact_id, origin: 'worker', tx });
              dropped.push('duplicate_confirmed');
            } else {
              dropped.push('duplicate_same_evidence');
            }
            continue;
          }
          const created = insertFact(store, { tx, at, actor: 'system:memory-worker', origin: 'worker', scope,
            category: candidate.category, layer: 'L1', status: candidate.status, semanticKey: candidate.semanticKey,
            content: candidate.content, summary: candidate.summary, epistemic: candidate.epistemic,
            confidence: candidate.confidence, source: candidate.source, evidence: candidate.evidence,
            scopePending: candidate.scopePending });
          for (const sourceId of liveSources) {
            sql(store, `INSERT OR IGNORE INTO mem_lineage(derived_fact_id, source_fact_id, relation)
              VALUES (:derived, :source, 'derived')`).run({ derived: created.factId, source: sourceId });
          }
          written.push(created.factId);
        }
        return { written, dropped, disputed };
      }
    },
    reflect: {
      async prepare(job) {
        if (typeof reviewer !== 'function') return { verdict: null };
        const row = freshRead(store, () => currentVersionRow(store, job.vid));
        return { verdict: isLive(row) ? await reviewer(row) : null };
      },
      commit(job, prepared, { tx }) {
        const row = currentVersionRow(store, job.vid);
        if (!isLive(row) || row.status !== 'candidate') return { skipped: 'stale' };
        // Unsettled scope: never auto-activate; a human picks user vs project.
        if (row.scope_pending) return { skipped: 'scope_pending' };
        if (!scopeHasPurpose(store, { type: row.scope_type, id: row.scope_id }, 'consolidation')) return { skipped: 'not_authorized' };
        let evidence = [];
        try { evidence = JSON.parse(row.evidence_json || '[]'); } catch { evidence = []; }
        const refs = new Set(evidence.map((item) => item.ref));
        const verdict = prepared.verdict
          || (row.epistemic === 'fact' && refs.size >= 2 ? 'verify' : 'keep');
        if (verdict === 'reject') {
          sql(store, "UPDATE mem_facts SET status = 'invalidated', updated_tx = :tx, revision = revision + 1 WHERE fact_id = :id")
            .run({ tx, id: row.fact_id });
          appendEvent(store, { kind: 'invalidate', factId: row.fact_id, vid: row.vid, origin: 'worker', tx });
        }
        if (verdict === 'verify') {
          sql(store, "UPDATE mem_facts SET status = 'active', updated_tx = :tx, revision = revision + 1 WHERE fact_id = :id")
            .run({ tx, id: row.fact_id });
          appendEvent(store, { kind: 'verify', factId: row.fact_id, vid: row.vid, origin: 'worker', tx });
        }
        return { verdict };
      }
    },
    consolidate: {
      async prepare() { return {}; },
      commit(job, _prepared, { tx }) {
        const scope = parseScope(job.payload.scope);
        if (!scopeHasPurpose(store, scope, 'consolidation')) return { skipped: 'not_authorized' };
        const rows = sql(store, `SELECT f.fact_id, f.semantic_key, f.confirm_count, v.content_hash, v.vid FROM mem_facts f
          JOIN mem_versions v ON v.fact_id = f.fact_id AND v.tx_to IS NULL AND v.valid_to_ms IS NULL
          WHERE f.scope_type = :type AND f.scope_id = :id AND f.status = 'active' AND f.layer <> 'L2'
            AND NOT EXISTS (SELECT 1 FROM mem_purpose_grants d WHERE d.fact_id = f.fact_id AND d.purpose = 'consolidation'
              AND d.effect = 'deny' AND d.revoked_tx IS NULL)
          ORDER BY f.created_tx, f.fact_id`).all({ type: scope.type, id: scope.id });
        const survivors = new Map();
        const merged = [];
        for (const row of rows) {
          const key = row.semantic_key ? `k:${row.semantic_key}` : `h:${row.content_hash}`;
          const survivor = survivors.get(key);
          if (!survivor) { survivors.set(key, row); continue; }
          if (survivor.content_hash !== row.content_hash) continue; // same key, different claims: Reflection's job.
          sql(store, "UPDATE mem_facts SET status = 'invalidated', updated_tx = :tx, revision = revision + 1 WHERE fact_id = :id")
            .run({ tx, id: row.fact_id });
          sql(store, 'UPDATE mem_facts SET confirm_count = confirm_count + 1 + :n WHERE fact_id = :id')
            .run({ n: Number(row.confirm_count), id: survivor.fact_id });
          appendEvent(store, { kind: 'confirm', factId: survivor.fact_id, origin: 'worker', tx });
          sql(store, `INSERT OR IGNORE INTO mem_lineage(derived_fact_id, source_fact_id, source_vid, relation)
            VALUES (:survivor, :merged, :vid, 'merged')`).run({ survivor: survivor.fact_id, merged: row.fact_id, vid: row.vid });
          appendEvent(store, { kind: 'invalidate', factId: row.fact_id, vid: row.vid, origin: 'worker', tx });
          merged.push(row.fact_id);
        }
        return { merged };
      }
    },
    reconcile: {
      async prepare(job) {
        if (typeof reconciler !== 'function') return { facts: [] };
        const scope = parseScope(job.payload.scope);
        const snap = freshRead(store, () => {
          if (!scopeHasPurpose(store, scope, 'consolidation')) return { facts: [], skipped: 'not_authorized' };
          const signature = reconcileSignature(store, scope);
          const marker = sql(store, 'SELECT value FROM mem_meta WHERE key = :key').get({ key: `reconciled:${job.payload.scope}` });
          if (marker?.value === signature) return { facts: [], skipped: 'unchanged' };
          const lastAt = Number(sql(store, 'SELECT value FROM mem_meta WHERE key = :key').get({ key: `reconciled:at:${job.payload.scope}` })?.value || -1);
          const interval = Math.max(1, maintenanceIntervalMs);
          if (lastAt >= 0 && Math.floor(lastAt / interval) === Math.floor(store.now() / interval)) return { facts: [], skipped: 'interval' };
          return { facts: reconcileSnapshot(store, scope, { maxFacts: reconcileMaxFacts, maxChars: reconcileMaxChars }) };
        });
        if (snap.skipped || snap.facts.length < 2) return { facts: [], skipped: snap.skipped || 'too_few' };
        const plan = await reconciler({ scope, facts: snap.facts.map(({ ref, category, layer, disputed, content, factId }) =>
          ({ ref, factId, category, layer, disputed, content })) });
        return { facts: snap.facts, plan: plan && typeof plan === 'object' ? plan : {}, ranAt: store.now() };
      },
      commit(job, prepared, { tx, at }) {
        const scope = parseScope(job.payload.scope);
        if (!scopeHasPurpose(store, scope, 'consolidation')) return { skipped: 'not_authorized' };
        const markReconciled = () => sql(store, `INSERT INTO mem_meta(key, value) VALUES (:key, :value)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run({ key: `reconciled:${job.payload.scope}`, value: reconcileSignature(store, scope) });
        if (prepared.skipped) {
          if (prepared.skipped === 'too_few') markReconciled();
          return { skipped: prepared.skipped };
        }
        const byRef = new Map(prepared.facts.map((fact) => [fact.ref, fact]));
        const used = new Set();
        const stale = [];
        // Every referenced fact must be exactly the version the model saw,
        // still active, still in this scope, not denied for consolidation.
        const live = (ref) => {
          const fact = byRef.get(String(ref || ''));
          if (!fact || used.has(fact.factId)) return null;
          const row = liveLinkTarget(store, fact.factId, [scope]);
          const denied = row && sql(store, `SELECT 1 FROM mem_purpose_grants WHERE fact_id = :id AND purpose = 'consolidation'
            AND effect = 'deny' AND revoked_tx IS NULL`).get({ id: fact.factId });
          if (!row || row.status !== 'active' || Number(row.vid) !== fact.vid || denied) { stale.push(fact.ref); return null; }
          return { ...fact, row };
        };
        const merged = [];
        const superseded = [];
        const disputed = [];
        const rejected = [];
        const plan = prepared.plan || {};
        for (const merge of (Array.isArray(plan.merges) ? plan.merges : []).slice(0, 20)) {
          const keep = live(merge?.keep);
          if (!keep) continue;
          const drops = [];
          for (const ref of (Array.isArray(merge?.drop) ? merge.drop : []).slice(0, 10)) {
            const drop = live(ref);
            if (drop && !drop.pinned) drops.push(drop);
          }
          if (!drops.length) continue;
          let content = normalizeMemoryText(merge?.content || '');
          if (content && content !== normalizeMemoryText(keep.row.content)) {
            if (scope.type === 'user') {
              const normalized = normalizeUserScopeContent(content);
              if (normalized.repoBound) { rejected.push('repo_bound'); continue; }
              content = normalized.content;
            }
            // A merged rewrite must pass the same gates as any write: no
            // secrets, no resurrected deleted content.
            if (content.length < 6 || content.length > 2000 || isSensitiveMemoryContent(content)) { rejected.push('invalid_content'); continue; }
            if (isTombstonedAnywhere(store, [scope], contentHash(content), keep.row.semantic_key || '')) { rejected.push('tombstoned'); continue; }
            reviseFact(store, { fact: keep.row, tx, at, candidate: { content, summary: '', epistemic: 'fact',
              confidence: Math.max(Number(keep.row.confidence || 0.8), ...drops.map(() => 0.8)),
              source: { kind: 'worker', ref: `reconcile:${tx}` },
              evidence: [keep, ...drops].map((item) => ({ kind: 'memory', ref: item.factId, factId: item.factId })),
              semanticKey: keep.row.semantic_key || '' } });
          }
          used.add(keep.factId);
          for (const drop of drops) {
            used.add(drop.factId);
            sql(store, "UPDATE mem_facts SET status = 'invalidated', updated_tx = :tx, revision = revision + 1 WHERE fact_id = :id")
              .run({ tx, id: drop.factId });
            sql(store, 'UPDATE mem_facts SET confirm_count = confirm_count + 1 + :n WHERE fact_id = :id')
              .run({ n: Number(drop.row.confirm_count || 0), id: keep.factId });
            sql(store, `INSERT OR IGNORE INTO mem_lineage(derived_fact_id, source_fact_id, source_vid, relation)
              VALUES (:keep, :drop, :vid, 'merged')`).run({ keep: keep.factId, drop: drop.factId, vid: drop.vid });
            appendEvent(store, { kind: 'invalidate', factId: drop.factId, vid: drop.vid, origin: 'worker', tx });
            appendEvent(store, { kind: 'confirm', factId: keep.factId, origin: 'worker', tx });
            merged.push(drop.factId);
          }
        }
        for (const item of (Array.isArray(plan.supersedes) ? plan.supersedes : []).slice(0, 20)) {
          const fresh = live(item?.new);
          const old = fresh && live(item?.old);
          // Only a newer fact may replace an older one; pinned facts stay.
          if (!fresh || !old || old.pinned || old.createdTx >= fresh.createdTx) continue;
          used.add(fresh.factId); used.add(old.factId);
          sql(store, "UPDATE mem_facts SET status = 'invalidated', updated_tx = :tx, revision = revision + 1 WHERE fact_id = :id")
            .run({ tx, id: old.factId });
          sql(store, `INSERT OR IGNORE INTO mem_lineage(derived_fact_id, source_fact_id, source_vid, relation)
            VALUES (:fresh, :old, :vid, 'superseded')`).run({ fresh: fresh.factId, old: old.factId, vid: old.vid });
          appendEvent(store, { kind: 'invalidate', factId: old.factId, vid: old.vid, origin: 'worker', tx });
          superseded.push(old.factId);
        }
        for (const conflict of (Array.isArray(plan.conflicts) ? plan.conflicts : []).slice(0, 20)) {
          const refs = Array.isArray(conflict?.ids) ? conflict.ids : [];
          const facts = refs.map((ref) => live(ref)).filter(Boolean);
          if (facts.length < 2) continue;
          const note = `conflicts with ${facts.length - 1} other fact(s): ${String(conflict?.note || 'contradiction').replace(/\s+/g, ' ').slice(0, 140)}`;
          for (const fact of facts) {
            used.add(fact.factId);
            if (Number(fact.row.disputed) === 1) continue;
            sql(store, 'UPDATE mem_facts SET disputed = 1, dispute_note = :note, updated_tx = :tx WHERE fact_id = :id')
              .run({ note, tx, id: fact.factId });
            appendEvent(store, { kind: 'dispute', factId: fact.factId, vid: fact.vid, origin: 'worker', tx });
            disputed.push(fact.factId);
          }
        }
        // Stale input means the plan was about an older state: look again next time.
        if (!stale.length) markReconciled();
        sql(store, `INSERT INTO mem_meta(key, value) VALUES (:key, :value)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run({ key: `reconciled:at:${job.payload.scope}`, value: String(prepared.ranAt || at) });
        return { merged, superseded, disputed, stale, rejected };
      }
    },
    promote_demote: {
      async prepare() { return {}; },
      commit(job, _prepared, { tx, at }) {
        const scope = parseScope(job.payload.scope);
        if (!scopeHasPurpose(store, scope, 'consolidation')) return { skipped: 'not_authorized' };
        const promoted = [];
        const demoted = [];
        // Decay runs on freshness: the newest version or independent
        // confirmation. updated_tx is bumped by promote/demote themselves, so
        // using it reset the clock and a demoted fact was re-promoted in the
        // same job.
        // Actual use (memory_read, a citation in a reply) refreshes a fact
        // too, so what is used stays and what is merely re-confirmed decays.
        const FRESH_SQL = `MAX(COALESCE(f.last_used_ms, 0), (SELECT at_ms FROM mem_tx WHERE tx = MAX(v.tx_from,
          COALESCE((SELECT MAX(c.tx) FROM mem_confirmations c WHERE c.fact_id = f.fact_id), 0))))`;
        const weightOf = (row) => Number(row.confidence)
          * 0.5 ** (Math.max(0, (at - Number(row.fresh_ms)) / 86_400_000) / halfLifeDays);
        const decayed = sql(store, `SELECT f.fact_id, v.vid, v.confidence, ${FRESH_SQL} AS fresh_ms FROM mem_facts f
          JOIN mem_versions v ON v.fact_id = f.fact_id AND v.tx_to IS NULL AND v.valid_to_ms IS NULL
          WHERE f.scope_type = :type AND f.scope_id = :id AND f.status = 'active' AND f.layer = 'L0' AND f.pinned = 0`)
          .all({ type: scope.type, id: scope.id });
        for (const row of decayed) {
          if (weightOf(row) >= demoteBelow) continue;
          sql(store, "UPDATE mem_facts SET layer = 'L1', updated_tx = :tx WHERE fact_id = :id").run({ tx, id: row.fact_id });
          appendEvent(store, { kind: 'demote', factId: row.fact_id, vid: row.vid, origin: 'worker', tx });
          demoted.push(row.fact_id);
        }
        let core = Number(sql(store, `SELECT COUNT(*) AS n FROM mem_facts WHERE scope_type = :type AND scope_id = :id
          AND status = 'active' AND layer = 'L0'`).get({ type: scope.type, id: scope.id }).n);
        const eligible = sql(store, `SELECT f.fact_id, v.vid, v.confidence, ${FRESH_SQL} AS fresh_ms FROM mem_facts f
          JOIN mem_versions v ON v.fact_id = f.fact_id AND v.tx_to IS NULL AND v.valid_to_ms IS NULL
          WHERE f.scope_type = :type AND f.scope_id = :id AND f.status = 'active' AND f.layer = 'L1'
            AND f.category IN ('preference','decision') AND v.epistemic = 'fact' AND v.confidence >= 0.8
            AND f.disputed = 0 AND (f.confirm_count >= :min OR f.hit_count >= :uses)
          ORDER BY f.confirm_count + f.hit_count DESC, f.created_tx, f.fact_id`)
          .all({ type: scope.type, id: scope.id, min: promoteConfirmations, uses: promoteUses });
        for (const row of eligible) {
          if (core >= coreLimit) break;
          if (weightOf(row) < demoteBelow) continue; // stale: needs fresh evidence first
          sql(store, "UPDATE mem_facts SET layer = 'L0', updated_tx = :tx WHERE fact_id = :id").run({ tx, id: row.fact_id });
          appendEvent(store, { kind: 'promote', factId: row.fact_id, vid: row.vid, origin: 'worker', tx });
          promoted.push(row.fact_id);
          core += 1;
        }
        return { promoted, demoted };
      }
    }
  };

  /** Run one due job. Returns null when the queue is idle. */
  async function runOnce() {
    const job = claim();
    if (!job) return null;
    const handler = handlers[job.kind];
    try {
      if (!handler) throw new Error(`unknown job kind ${job.kind}`);
      const prepared = await handler.prepare(job);
      const result = writeTx(store, 'worker', (ctx) => {
        const state = sql(store, 'SELECT status, lease_until_ms FROM mem_jobs WHERE job_id = :id').get({ id: job.job_id });
        // A delete may have cancelled this job while prepare was running.
        if (state?.status !== 'running') return { skipped: state?.status || 'missing' };
        // A slow prepare outlived its lease and another run re-claimed the
        // job: that run owns the commit now.
        if (Number(state.lease_until_ms) !== Number(job.leaseUntil)) return { skipped: 'lease_lost' };
        const out = handler.commit(job, prepared, ctx);
        sql(store, "UPDATE mem_jobs SET status = 'done', finished_tx = :tx, lease_until_ms = NULL, last_error = '' WHERE job_id = :id")
          .run({ tx: ctx.tx, id: job.job_id });
        return out;
      });
      return { job: job.kind, jobId: Number(job.job_id), ok: true, result };
    } catch (error) {
      writeTx(store, 'worker', ({ tx, at }) => {
        const dead = job.attempts >= Number(job.max_attempts);
        sql(store, `UPDATE mem_jobs SET status = :status, next_run_ms = :next, lease_until_ms = NULL, last_error = :error,
            finished_tx = :finished WHERE job_id = :id AND status = 'running' AND lease_until_ms = :lease`)
          .run({ status: dead ? 'dead' : 'pending', next: at + backoffMs(job.attempts), error: String(error?.message || error),
            finished: dead ? tx : null, id: job.job_id, lease: job.leaseUntil });
      });
      return { job: job.kind, jobId: Number(job.job_id), ok: false, error: String(error?.message || error) };
    }
  }

  /** Pump events and run due jobs until idle (bounded). */
  /**
   * Periodic maintenance, at most once per scope per interval: decay needs
   * time to pass (and use is not an event), reconciliation needs a quiet
   * look at a whole scope. Dedupe keys carry the time bucket.
   */
  function scheduleMaintenance() {
    return writeTx(store, 'worker', ({ tx, at }) => {
      const bucket = Math.floor(at / Math.max(1, maintenanceIntervalMs));
      const scopes = sql(store, `SELECT DISTINCT scope_type, scope_id FROM mem_facts
        WHERE status = 'active' AND layer IN ('L0','L1')`).all();
      let created = 0;
      for (const row of scopes) {
        const key = `${row.scope_type}:${row.scope_id}`;
        created += enqueue(store, { kind: 'promote_demote', dedupeKey: `promote_demote:${key}:t${bucket}`, payload: { scope: key }, origin: 'worker', tx });
        if (typeof reconciler === 'function') {
          // Keyed by the scope's content too: a run that found too few facts
          // does not use up the interval. The LLM itself runs at most once per
          // interval (checked in prepare).
          const signature = reconcileSignature(store, { type: row.scope_type, id: row.scope_id });
          const marker = sql(store, 'SELECT value FROM mem_meta WHERE key = :key').get({ key: `reconciled:${key}` });
          if (marker?.value !== signature) {
            created += enqueue(store, { kind: 'reconcile', dedupeKey: `reconcile:${key}:${signature}:t${bucket}`, payload: { scope: key }, origin: 'worker', tx });
          }
        }
      }
      return created;
    });
  }

  async function drain({ maxJobs = 1000 } = {}) {
    const results = [];
    scheduleMaintenance();
    for (let round = 0; round < 20; round += 1) {
      const pumped = pump();
      let ran = 0;
      while (results.length < maxJobs) {
        const result = await runOnce();
        if (!result) break;
        results.push(result);
        ran += 1;
      }
      if (pumped.events === 0 && ran === 0) break;
    }
    // Lexical indexing always finishes before any optional remote work.
    if (aliasGenerator && results.length < maxJobs) {
      for (const scope of scopes) {
        if (results.length >= maxJobs) break;
        const result = await indexMemoryAliases(store, { principal, scope, aliasGenerator });
        if (result) results.push(result);
      }
    }
    return results;
  }

  return { pump, runOnce, drain, enqueueExtraction, scheduleMaintenance, isDreamKind: (kind) => DREAM_KINDS.has(kind) };
}

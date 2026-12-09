// Synchronous write path for explicit user operations (diagram block 3):
// one IMMEDIATE transaction per call, idempotency keys, optimistic locking on
// mem_facts.revision. Derived views are NOT touched here; the transaction only
// appends change events, which the worker turns into index/dreaming jobs.

import { randomUUID } from 'node:crypto';
import { isSensitiveMemoryContent } from '../memory-policy.js';
import { sql, writeTx } from './db.js';
import { contentHash, toSearchText } from './text.js';

export const CATEGORIES = Object.freeze(['preference', 'decision', 'domain', 'experience', 'candidate', 'raw']);
// Schema accepts all four; only user (personal) and project are enabled.
export const SCOPE_TYPES = Object.freeze(['user', 'agent', 'project', 'team']);
export const ACTIVE_SCOPE_TYPES = Object.freeze(['user', 'project']);
const WRITE_ROLES = new Set(['owner', 'editor']);

export class MemoryConflictError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'MemoryConflictError';
    this.code = 'MEMORY_CONFLICT';
    Object.assign(this, details);
  }
}

export class MemoryPermissionError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MemoryPermissionError';
    this.code = 'MEMORY_FORBIDDEN';
  }
}

function assertScope(scope) {
  if (!scope || !SCOPE_TYPES.includes(scope.type) || !String(scope.id || '')) {
    throw new Error(`invalid memory scope: ${JSON.stringify(scope)}`);
  }
  if (!ACTIVE_SCOPE_TYPES.includes(scope.type)) {
    throw new Error(`memory scope type disabled: ${scope.type}`);
  }
}

function layerFor(category, layer) {
  if (layer) return layer;
  if (category === 'raw') return 'L2';
  return 'L1';
}

export function appendEvent(store, { kind, factId = null, vid = null, origin, tx }) {
  sql(store, 'INSERT INTO mem_events(kind, fact_id, vid, origin, tx) VALUES (:kind, :factId, :vid, :origin, :tx)')
    .run({ kind, factId, vid, origin, tx });
}

function roleOf(store, principal, scope) {
  return sql(store, `SELECT role FROM mem_acl WHERE principal = :principal AND scope_type = :type AND scope_id = :id
    AND revoked_tx IS NULL ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'editor' THEN 1 ELSE 2 END LIMIT 1`)
    .get({ principal, type: scope.type, id: scope.id })?.role || null;
}

export function scopeHasPurpose(store, scope, purpose) {
  return Boolean(sql(store, `SELECT 1 FROM mem_purpose_grants WHERE fact_id IS NULL AND scope_type = :type
    AND scope_id = :id AND purpose = :purpose AND effect = 'allow' AND revoked_tx IS NULL`)
    .get({ type: scope.type, id: scope.id, purpose }));
}

/**
 * Deleted content must not come back through extraction: check every scope
 * the job may write to (admission can classify the same text differently),
 * and the deleted fact's semantic key (catches paraphrases).
 */
export function isTombstonedAnywhere(store, scopes, hash, semanticKey = '') {
  const keys = [hash, ...(semanticKey ? [`key:${semanticKey}`] : [])];
  return scopes.some((scope) => keys.some((key) => isTombstonedContent(store, scope, key)));
}

/** Record evidence refs for a fact; returns how many were new. */
export function recordConfirmations(store, factId, evidence = [], tx) {
  let added = 0;
  for (const ref of new Set((evidence || []).map((item) => String(item?.ref || '')).filter(Boolean))) {
    added += Number(sql(store, 'INSERT OR IGNORE INTO mem_confirmations(fact_id, ref, tx) VALUES (:factId, :ref, :tx)')
      .run({ factId, ref, tx }).changes || 0);
  }
  return added;
}

export function isTombstonedContent(store, scope, hash) {
  return Boolean(sql(store, `SELECT 1 FROM mem_tombstone_hashes WHERE scope_type = :type AND scope_id = :id
    AND content_hash = :hash`).get({ type: scope.type, id: scope.id, hash }));
}

function withIdempotency(store, key, op, tx, task) {
  if (!key) return task();
  const existing = sql(store, 'SELECT op, result_json FROM mem_idempotency WHERE key = :key').get({ key });
  if (existing) {
    if (existing.op !== op) throw new MemoryConflictError(`idempotency key reused for a different op (${existing.op})`);
    return { ...JSON.parse(existing.result_json), replayed: true };
  }
  const result = task();
  sql(store, 'INSERT INTO mem_idempotency(key, op, result_json, tx) VALUES (:key, :op, :json, :tx)')
    .run({ key, op, json: JSON.stringify(result), tx });
  return result;
}

function loadFact(store, factId) {
  return sql(store, 'SELECT * FROM mem_facts WHERE fact_id = :factId').get({ factId });
}

function currentVersions(store, factId) {
  return sql(store, 'SELECT * FROM mem_versions WHERE fact_id = :factId AND tx_to IS NULL ORDER BY vid')
    .all({ factId });
}

/** Insert one version row; returns vid. */
export function insertVersion(store, { factId, version, content, summary, epistemic, confidence, source, evidence,
  validFromMs, validToMs = null, tx, supersedesVid = null }) {
  return Number(sql(store, `INSERT INTO mem_versions(fact_id, version, content, summary, search_text, epistemic,
      confidence, source_kind, source_ref, evidence_json, content_hash, valid_from_ms, valid_to_ms, tx_from, supersedes_vid)
    VALUES (:factId, :version, :content, :summary, :searchText, :epistemic, :confidence, :sourceKind, :sourceRef,
      :evidence, :hash, :validFrom, :validTo, :tx, :supersedes)`).run({
    factId, version, content, summary: summary || '', searchText: toSearchText(`${summary || ''} ${content}`),
    epistemic: epistemic === 'inference' ? 'inference' : 'fact',
    confidence: Number.isFinite(Number(confidence)) ? Number(confidence) : 0.8,
    sourceKind: source?.kind || '', sourceRef: source?.ref || '',
    evidence: JSON.stringify(Array.isArray(evidence) ? evidence : []), hash: contentHash(content),
    validFrom: validFromMs, validTo: validToMs, tx, supersedes: supersedesVid
  }).lastInsertRowid);
}

/** Core insert used by both user saves and worker admissions (inside a tx). */
export function insertFact(store, { tx, at, actor, origin, scope, category, layer, status = 'active', semanticKey = '',
  content, summary, epistemic = 'fact', confidence, source, evidence, validFromMs, purposes = [], factId,
  pinned, scopePending = false }) {
  const id = factId || `m_${randomUUID()}`;
  sql(store, `INSERT INTO mem_facts(fact_id, scope_type, scope_id, category, layer, status, semantic_key, created_by,
      origin, pinned, scope_pending, created_tx, updated_tx)
    VALUES (:id, :type, :scopeId, :category, :layer, :status, :key, :actor, :origin, :pinned, :pending, :tx, :tx)`)
    .run({ id, type: scope.type, scopeId: scope.id, category, layer, status, key: semanticKey, actor, origin,
      pinned: (pinned ?? (origin === 'user' && layer === 'L0')) ? 1 : 0, pending: scopePending ? 1 : 0, tx });
  const vid = insertVersion(store, { factId: id, version: 1, content, summary, epistemic, confidence, source, evidence,
    validFromMs: validFromMs ?? at, tx });
  for (const purpose of purposes) {
    sql(store, `INSERT INTO mem_purpose_grants(fact_id, purpose, granted_tx) VALUES (:id, :purpose, :tx)`)
      .run({ id, purpose, tx });
  }
  recordConfirmations(store, id, evidence, tx);
  appendEvent(store, { kind: 'add', factId: id, vid, origin, tx });
  return { factId: id, vid, revision: 1, version: 1 };
}

export function createMemoryWriter(store, { principal } = {}) {
  if (!principal) throw new Error('memory writer needs a principal');

  function requireWrite(scope) {
    const role = roleOf(store, principal, scope);
    if (!WRITE_ROLES.has(role)) throw new MemoryPermissionError(`${principal} cannot write ${scope.type}:${scope.id}`);
  }

  function requireOwner(scope) {
    if (roleOf(store, principal, scope) !== 'owner') {
      throw new MemoryPermissionError(`${principal} is not owner of ${scope.type}:${scope.id}`);
    }
  }

  /** Bootstrap: the first owner of a scope (e.g. the local user on first run). */
  function ensureOwner(scope) {
    assertScope(scope);
    return writeTx(store, 'user', ({ tx }) => {
      const owners = sql(store, `SELECT principal FROM mem_acl WHERE scope_type = :type AND scope_id = :id
        AND role = 'owner' AND revoked_tx IS NULL`).all({ type: scope.type, id: scope.id });
      if (owners.some((row) => row.principal === principal)) return { created: false };
      if (owners.length > 0) throw new MemoryPermissionError(`${scope.type}:${scope.id} already has an owner`);
      sql(store, `INSERT INTO mem_acl(principal, scope_type, scope_id, role, granted_tx) VALUES (:principal, :type, :id, 'owner', :tx)`)
        .run({ principal, type: scope.type, id: scope.id, tx });
      return { created: true };
    });
  }

  function grantRole({ scope, to, role }) {
    assertScope(scope);
    return writeTx(store, 'user', ({ tx }) => {
      requireOwner(scope);
      sql(store, `INSERT INTO mem_acl(principal, scope_type, scope_id, role, granted_tx) VALUES (:to, :type, :id, :role, :tx)`)
        .run({ to, type: scope.type, id: scope.id, role, tx });
      appendEvent(store, { kind: 'grant', origin: 'user', tx });
      return { ok: true };
    });
  }

  function revokeRole({ scope, from }) {
    assertScope(scope);
    return writeTx(store, 'user', ({ tx }) => {
      requireOwner(scope);
      const changes = Number(sql(store, `UPDATE mem_acl SET revoked_tx = :tx WHERE principal = :from AND scope_type = :type
        AND scope_id = :id AND revoked_tx IS NULL`).run({ tx, from, type: scope.type, id: scope.id }).changes || 0);
      appendEvent(store, { kind: 'revoke', origin: 'user', tx });
      return { revoked: changes };
    });
  }

  /** Purpose authorization for a whole scope or for one fact. */
  function grantPurpose({ scope, factId, purpose }) {
    return writeTx(store, 'user', ({ tx }) => {
      if (factId) {
        const fact = loadFact(store, factId);
        if (!fact) throw new Error(`unknown fact ${factId}`);
        requireWrite({ type: fact.scope_type, id: fact.scope_id });
        sql(store, `UPDATE mem_purpose_grants SET revoked_tx = :tx WHERE fact_id = :factId AND purpose = :purpose
          AND effect = 'deny' AND revoked_tx IS NULL`).run({ tx, factId, purpose });
        sql(store, 'INSERT INTO mem_purpose_grants(fact_id, purpose, granted_tx) VALUES (:factId, :purpose, :tx)')
          .run({ factId, purpose, tx });
      } else {
        assertScope(scope);
        requireWrite(scope);
        sql(store, `INSERT INTO mem_purpose_grants(scope_type, scope_id, purpose, granted_tx) VALUES (:type, :id, :purpose, :tx)`)
          .run({ type: scope.type, id: scope.id, purpose, tx });
      }
      appendEvent(store, { kind: 'grant', factId: factId || null, origin: 'user', tx });
      return { ok: true };
    });
  }

  /** Revoking a fact-level purpose also overrides any scope-level allow (explicit deny). */
  function revokePurpose({ scope, factId, purpose }) {
    return writeTx(store, 'user', ({ tx }) => {
      if (factId) {
        const fact = loadFact(store, factId);
        if (!fact) throw new Error(`unknown fact ${factId}`);
        requireWrite({ type: fact.scope_type, id: fact.scope_id });
        sql(store, `UPDATE mem_purpose_grants SET revoked_tx = :tx WHERE fact_id = :factId AND purpose = :purpose
          AND effect = 'allow' AND revoked_tx IS NULL`).run({ tx, factId, purpose });
        sql(store, `INSERT INTO mem_purpose_grants(fact_id, purpose, effect, granted_tx) VALUES (:factId, :purpose, 'deny', :tx)`)
          .run({ factId, purpose, tx });
      } else {
        assertScope(scope);
        requireWrite(scope);
        sql(store, `UPDATE mem_purpose_grants SET revoked_tx = :tx WHERE fact_id IS NULL AND scope_type = :type
          AND scope_id = :id AND purpose = :purpose AND revoked_tx IS NULL`)
          .run({ tx, type: scope.type, id: scope.id, purpose });
      }
      appendEvent(store, { kind: 'revoke', factId: factId || null, origin: 'user', tx });
      return { ok: true };
    });
  }

  function save({ idempotencyKey, scope, category = 'preference', layer, content, summary = '', epistemic = 'fact',
    confidence = 0.9, source = { kind: 'user', ref: '' }, evidence = [], validFromMs, semanticKey = '', purposes = [],
    status, scopePending = false }) {
    assertScope(scope);
    if (!CATEGORIES.includes(category)) throw new Error(`invalid category: ${category}`);
    const text = String(content || '').trim();
    if (!text) throw new Error('memory content is empty');
    if (isSensitiveMemoryContent(`${summary} ${text}`)) throw new Error('Refusing to store sensitive or secret-like memory content');
    return writeTx(store, 'user', ({ tx, at }) => withIdempotency(store, idempotencyKey, 'save', tx, () => {
      requireWrite(scope);
      const wanted = status === 'candidate' || category === 'candidate' || scopePending ? 'candidate' : 'active';
      const targetLayer = layerFor(category, layer);
      // Re-saving identical content in the same scope is idempotent: return the
      // live fact instead of inserting a duplicate that Dream later invalidates.
      // Raw L2 session records are evidence, not beliefs, and are never deduped.
      if (targetLayer !== 'L2' && category !== 'raw') {
        const existing = sql(store, `SELECT f.fact_id, f.status, f.layer FROM mem_facts f JOIN mem_versions v ON v.fact_id = f.fact_id
          AND v.tx_to IS NULL AND v.valid_to_ms IS NULL
          WHERE f.scope_type = :type AND f.scope_id = :id AND f.status IN ('active','candidate') AND f.layer <> 'L2'
          AND v.content_hash = :hash ORDER BY (f.status = 'active') DESC, f.created_tx LIMIT 1`)
          .get({ type: scope.type, id: scope.id, hash: contentHash(text) });
        if (existing) {
          // Only independent evidence confirms (0012): re-citing a counted ref does not.
          if (recordConfirmations(store, existing.fact_id, evidence, tx) > 0) {
            sql(store, 'UPDATE mem_facts SET confirm_count = confirm_count + 1 WHERE fact_id = :id').run({ id: existing.fact_id });
            appendEvent(store, { kind: 'confirm', factId: existing.fact_id, origin: 'user', tx });
          }
          // An explicit (active) save of a staged candidate accepts it; a candidate
          // proposal never demotes an active fact.
          let promoted = false;
          if (wanted === 'active' && existing.status === 'candidate') {
            sql(store, `UPDATE mem_facts SET status = 'active', scope_pending = 0, revision = revision + 1, updated_tx = :tx
              WHERE fact_id = :id`).run({ tx, id: existing.fact_id });
            appendEvent(store, { kind: 'promote', factId: existing.fact_id, origin: 'user', tx });
            promoted = true;
          }
          return { factId: existing.fact_id, duplicate: true, status: promoted ? 'active' : existing.status };
        }
      }
      return insertFact(store, { tx, at, actor: principal, origin: 'user', scope, category,
        layer: targetLayer,
        status: wanted, semanticKey,
        content: text, summary, epistemic, confidence, source, evidence, validFromMs, purposes, scopePending });
    }));
  }

  /**
   * New version of a fact. mode 'change': the world changed at validFromMs, so
   * the old version stays true until then. mode 'correction': the old version
   * was wrong; it keeps its valid time but is closed in transaction time.
   */
  function update({ idempotencyKey, factId, expectedRevision, content, summary, epistemic, confidence, source,
    evidence, mode = 'change', validFromMs, layer }) {
    if (expectedRevision == null) throw new Error('update requires expectedRevision (optimistic lock)');
    const text = String(content || '').trim();
    if (!text) throw new Error('memory content is empty');
    if (isSensitiveMemoryContent(`${summary || ''} ${text}`)) throw new Error('Refusing to store sensitive or secret-like memory content');
    return writeTx(store, 'user', ({ tx, at }) => withIdempotency(store, idempotencyKey, 'update', tx, () => {
      const fact = loadFact(store, factId);
      if (!fact || fact.status === 'deleted' || fact.status === 'invalidated') throw new Error(`fact ${factId} is not writable`);
      requireWrite({ type: fact.scope_type, id: fact.scope_id });
      if (Number(fact.revision) !== Number(expectedRevision)) {
        throw new MemoryConflictError(`revision mismatch for ${factId}`, { expected: expectedRevision, actual: Number(fact.revision) });
      }
      const changeAt = validFromMs ?? at;
      const previous = currentVersions(store, factId);
      const head = previous.at(-1);
      // Close only the rows this write replaces; untouched history stays as is.
      const replaced = mode === 'change'
        ? previous.filter((row) => row.valid_to_ms == null || Number(row.valid_to_ms) > changeAt)
        : previous.filter((row) => row.vid === head?.vid);
      for (const row of replaced) {
        sql(store, 'UPDATE mem_versions SET tx_to = :tx WHERE vid = :vid').run({ tx, vid: row.vid });
        if (mode !== 'change' || Number(row.valid_from_ms) >= changeAt) continue;
        // Re-assert history: the old content stays valid up to the change point.
        sql(store, `INSERT INTO mem_versions(fact_id, version, content, summary, search_text, epistemic, confidence,
            source_kind, source_ref, evidence_json, content_hash, valid_from_ms, valid_to_ms, tx_from, supersedes_vid)
          SELECT fact_id, version, content, summary, search_text, epistemic, confidence, source_kind, source_ref,
            evidence_json, content_hash, valid_from_ms, :validTo, :tx, supersedes_vid FROM mem_versions WHERE vid = :vid`)
          .run({ validTo: changeAt, tx, vid: row.vid });
      }
      const version = Number(fact.current_version) + 1;
      const vid = insertVersion(store, {
        factId, version, content: text, summary: summary ?? head?.summary ?? '',
        epistemic: epistemic ?? head?.epistemic, confidence: confidence ?? head?.confidence,
        source: source ?? { kind: 'user', ref: '' }, evidence: evidence ?? [],
        validFromMs: mode === 'change' ? changeAt : (head ? Number(head.valid_from_ms) : at), tx, supersedesVid: head?.vid ?? null
      });
      sql(store, `UPDATE mem_facts SET revision = revision + 1, current_version = :version, updated_tx = :tx,
          layer = COALESCE(:layer, layer), disputed = 0, dispute_note = '' WHERE fact_id = :factId`).run({ version, tx, factId, layer: layer ?? null });
      for (const row of replaced) appendEvent(store, { kind: 'supersede', factId, vid: row.vid, origin: 'user', tx });
      appendEvent(store, { kind: 'update', factId, vid, origin: 'user', tx });
      return { factId, vid, version, revision: Number(fact.revision) + 1 };
    }));
  }

  function remove({ idempotencyKey, factId, expectedRevision, reason = '' }) {
    return writeTx(store, 'user', ({ tx }) => withIdempotency(store, idempotencyKey, 'delete', tx, () => {
      const fact = loadFact(store, factId);
      if (!fact) throw new Error(`unknown fact ${factId}`);
      const scope = { type: fact.scope_type, id: fact.scope_id };
      requireWrite(scope);
      if (expectedRevision != null && Number(fact.revision) !== Number(expectedRevision)) {
        throw new MemoryConflictError(`revision mismatch for ${factId}`, { expected: expectedRevision, actual: Number(fact.revision) });
      }
      if (fact.status === 'deleted') return { factId, deleted: false, invalidated: [] };
      return { factId, deleted: true, invalidated: tombstoneFact(store, { factId, tx, reason, origin: 'user' }) };
    }));
  }

  /**
   * Settle a scope-pending candidate: move it to user or project and activate it.
   * The caller must be able to write both the current and the target scope.
   */
  function resolveScope({ factId, scope, idempotencyKey }) {
    assertScope(scope);
    return writeTx(store, 'user', ({ tx }) => withIdempotency(store, idempotencyKey, 'resolve_scope', tx, () => {
      const fact = loadFact(store, factId);
      if (!fact || fact.status === 'deleted') throw new MemoryConflictError('fact not found', { factId });
      if (!fact.scope_pending) throw new MemoryConflictError('fact scope is not pending', { factId });
      requireWrite({ type: fact.scope_type, id: fact.scope_id });
      requireWrite(scope);
      sql(store, `UPDATE mem_facts SET scope_type = :type, scope_id = :scopeId, scope_pending = 0, status = 'active',
        revision = revision + 1, updated_tx = :tx WHERE fact_id = :id`).run({ type: scope.type, scopeId: scope.id, tx, id: fact.fact_id });
      const vid = Number(sql(store, 'SELECT vid FROM mem_versions WHERE fact_id = :id AND tx_to IS NULL ORDER BY vid DESC LIMIT 1')
        .get({ id: fact.fact_id })?.vid || 0) || null;
      appendEvent(store, { kind: 'verify', factId: fact.fact_id, vid, origin: 'user', tx });
      return { factId: fact.fact_id, scope, revision: Number(fact.revision) + 1 };
    }));
  }

  return { principal, ensureOwner, grantRole, revokeRole, grantPurpose, revokePurpose, save, update, remove, resolveScope };
}

/**
 * Tombstone a fact inside an open write tx: hide it, remember every content
 * hash (no regeneration), cancel its pending jobs, and invalidate derived
 * facts transitively through lineage.
 */
/**
 * Usage signal for decay/promotion: the fact was actually used (read in full,
 * or cited in a reply). Not a content change: no revision, no event.
 */
export function recordMemoryUse(store, factIds = []) {
  const ids = [...new Set(factIds.map(String).filter(Boolean))];
  if (!ids.length) return 0;
  return writeTx(store, 'use', ({ at }) => {
    const bump = sql(store, `UPDATE mem_facts SET hit_count = hit_count + 1, last_used_ms = :at
      WHERE fact_id = :id AND status = 'active' AND layer IN ('L0','L1')`);
    let n = 0;
    for (const id of ids) n += Number(bump.run({ at, id }).changes || 0);
    return n;
  });
}

export function tombstoneFact(store, { factId, tx, reason, origin }) {
  const invalidated = [];
  const queue = [factId];
  const seen = new Set();
  while (queue.length) {
    const id = queue.shift();
    if (seen.has(id)) continue;
    seen.add(id);
    const fact = loadFact(store, id);
    if (!fact) continue;
    const isRoot = id === factId;
    sql(store, 'UPDATE mem_facts SET status = :status, deleted_tx = :tx, updated_tx = :tx, revision = revision + 1 WHERE fact_id = :id')
      .run({ status: isRoot ? 'deleted' : 'invalidated', tx, id });
    if (isRoot) {
      sql(store, `INSERT OR IGNORE INTO mem_tombstones(fact_id, scope_type, scope_id, deleted_tx, reason)
        VALUES (:id, :type, :scopeId, :tx, :reason)`).run({ id, type: fact.scope_type, scopeId: fact.scope_id, tx, reason });
    }
    if (fact.semantic_key) {
      sql(store, `INSERT OR IGNORE INTO mem_tombstone_hashes(scope_type, scope_id, content_hash, fact_id)
        VALUES (:type, :scopeId, :hash, :id)`).run({ type: fact.scope_type, scopeId: fact.scope_id, hash: `key:${fact.semantic_key}`, id });
    }
    for (const row of sql(store, 'SELECT DISTINCT content_hash FROM mem_versions WHERE fact_id = :id').all({ id })) {
      sql(store, `INSERT OR IGNORE INTO mem_tombstone_hashes(scope_type, scope_id, content_hash, fact_id)
        VALUES (:type, :scopeId, :hash, :id)`).run({ type: fact.scope_type, scopeId: fact.scope_id, hash: row.content_hash, id });
    }
    sql(store, `UPDATE mem_jobs SET status = 'cancelled', finished_tx = :tx WHERE fact_id = :id AND status IN ('pending','running')
      AND kind NOT IN ('deindex')`).run({ tx, id });
    for (const row of currentVersions(store, id)) {
      appendEvent(store, { kind: isRoot ? 'delete' : 'invalidate', factId: id, vid: row.vid, origin, tx });
    }
    if (!isRoot) invalidated.push(id);
    for (const row of sql(store, "SELECT derived_fact_id FROM mem_lineage WHERE source_fact_id = :id AND relation = 'derived'").all({ id })) {
      queue.push(row.derived_fact_id);
    }
  }
  return invalidated;
}

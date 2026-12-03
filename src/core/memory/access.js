// Controlled access layer: the only read path for memory and its derived
// views (FTS, vectors, L0 snapshot, Markdown export, tools).
//
// Invariants (Bruce t78u + diagram blocks 4, 6, 7, 9):
// - Each call opens a fresh short read transaction (freshRead); nothing is
//   cached across calls, so deletes/revokes are visible on the next read.
// - Authorization (ACL + purpose grant + tombstone + status) is a SQL
//   predicate applied BEFORE ORDER BY ... LIMIT k, never filtered afterwards.
// - Derived rows (FTS/vec) are only used to rank vids; every returned field is
//   re-read from the authoritative tables and joined to the current version,
//   so a stale index row can never surface a deleted or superseded version.
// - Permission and deletion are always judged on the latest state, even for
//   historical (as-of) version reads.

import { freshRead, sql, txAt } from './db.js';
import { toFtsQuery } from './text.js';
import { encodeVector } from './vector.js';

export const PURPOSES = Object.freeze(['retrieval', 'context_injection', 'consolidation', 'cross_session']);
const READ_ROLES = "('owner','editor','reader')";
const RRF_K = 60;

/** SQL predicate over alias f (mem_facts). Params: principal, purpose. */
export const AUTHORIZED_FACT_SQL = `
  NOT EXISTS (SELECT 1 FROM mem_tombstones t WHERE t.fact_id = f.fact_id)
  AND EXISTS (
    SELECT 1 FROM mem_acl a
    WHERE a.principal = :principal AND a.scope_type = f.scope_type AND a.scope_id = f.scope_id
      AND a.revoked_tx IS NULL AND a.role IN ${READ_ROLES}
  )
  AND EXISTS (
    SELECT 1 FROM mem_purpose_grants g
    WHERE g.revoked_tx IS NULL AND g.effect = 'allow' AND g.purpose = :purpose
      AND (g.fact_id = f.fact_id OR (g.fact_id IS NULL AND g.scope_type = f.scope_type AND g.scope_id = f.scope_id))
  )
  AND NOT EXISTS (
    SELECT 1 FROM mem_purpose_grants d
    WHERE d.revoked_tx IS NULL AND d.effect = 'deny' AND d.purpose = :purpose AND d.fact_id = f.fact_id
  )
`;

function statusFilter(includeCandidates) {
  return includeCandidates ? "f.status IN ('active','candidate')" : "f.status = 'active'";
}

function scopeFilter(scopes) {
  if (!Array.isArray(scopes) || scopes.length === 0) return { clause: '1', params: {} };
  const params = {};
  const parts = scopes.map((scope, index) => {
    params[`st${index}`] = scope.type;
    params[`si${index}`] = scope.id;
    return `(f.scope_type = :st${index} AND f.scope_id = :si${index})`;
  });
  return { clause: `(${parts.join(' OR ')})`, params };
}

function authorizedCte({ layers, includeCandidates, scopes }) {
  const layerList = (layers || []).filter((layer) => /^L[012]$/.test(layer));
  const scope = scopeFilter(scopes);
  return {
    params: scope.params,
    text: `
      WITH auth AS (
        SELECT v.vid, f.fact_id FROM mem_facts f
        JOIN mem_versions v ON v.fact_id = f.fact_id AND v.tx_to IS NULL
        WHERE ${statusFilter(includeCandidates)}
          ${layerList.length ? `AND f.layer IN (${layerList.map((l) => `'${l}'`).join(',')})` : ''}
          AND ${scope.clause}
          AND v.valid_from_ms <= :now AND (v.valid_to_ms IS NULL OR v.valid_to_ms > :now)
          AND ${AUTHORIZED_FACT_SQL}
      )`
  };
}

function rowToResult(row, extra = {}) {
  let evidence = [];
  try { evidence = JSON.parse(row.evidence_json || '[]'); } catch { evidence = []; }
  return {
    factId: row.fact_id,
    vid: Number(row.vid),
    version: Number(row.version),
    revision: Number(row.revision),
    scope: { type: row.scope_type, id: row.scope_id },
    category: row.category,
    layer: row.layer,
    status: row.status,
    content: row.content,
    summary: row.summary,
    epistemic: row.epistemic,
    confidence: Number(row.confidence),
    source: { kind: row.source_kind, ref: row.source_ref },
    evidence,
    validFromMs: Number(row.valid_from_ms),
    validToMs: row.valid_to_ms == null ? null : Number(row.valid_to_ms),
    txFrom: Number(row.tx_from),
    txTo: row.tx_to == null ? null : Number(row.tx_to),
    ...extra
  };
}

const RESULT_COLUMNS = `
  v.vid, v.version, v.content, v.summary, v.epistemic, v.confidence, v.source_kind, v.source_ref,
  v.evidence_json, v.valid_from_ms, v.valid_to_ms, v.tx_from, v.tx_to,
  f.fact_id, f.revision, f.scope_type, f.scope_id, f.category, f.layer, f.status, f.hit_count, f.confirm_count, f.updated_tx`;

/** Reciprocal Rank Fusion over ranked vid lists. */
export function fuseRrf(lists, k = RRF_K) {
  const scores = new Map();
  for (const list of lists) {
    list.forEach((vid, index) => {
      scores.set(vid, (scores.get(vid) || 0) + 1 / (k + index + 1));
    });
  }
  return [...scores.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
}

export function createMemoryAccess(store, { principal, embedder = null } = {}) {
  if (!principal) throw new Error('memory access needs a principal');

  const base = (purpose) => ({ principal, purpose, now: store.now() });

  /** Hybrid search (BM25 + vector, RRF). Authorization filters inside each ranked query. */
  async function search(query, {
    k = 5,
    purpose = 'retrieval',
    layers = ['L0', 'L1'],
    scopes = [],
    includeCandidates = false,
    candidatePool = 50,
    maxVectorDistance = 0.8
  } = {}) {
    if (!PURPOSES.includes(purpose)) throw new Error(`unknown purpose: ${purpose}`);
    const limit = Math.max(1, Math.min(50, Number(k) || 5));
    const pool = Math.max(limit, Number(candidatePool) || 50);
    // Embedding is async and touches no DB state, so compute it before the read.
    const queryVector = embedder && String(query || '').trim() ? await embedder.embed(String(query)) : null;
    return freshRead(store, () => {
      const cte = authorizedCte({ layers, includeCandidates, scopes });
      const params = { ...base(purpose), ...cte.params, pool };
      const lists = [];
      const match = toFtsQuery(query);
      if (match) {
        lists.push(sql(store, `${cte.text}
          SELECT auth.vid AS vid FROM mem_fts JOIN auth ON auth.vid = mem_fts.rowid
          WHERE mem_fts MATCH :match ORDER BY bm25(mem_fts) LIMIT :pool`)
          .all({ ...params, match }).map((row) => Number(row.vid)));
      }
      if (queryVector) {
        lists.push(sql(store, `${cte.text}
          SELECT auth.vid AS vid, ${store.vector.distanceSql}(mv.embedding, :qv) AS d
          FROM auth JOIN mem_vectors mv ON mv.vid = auth.vid AND mv.model = :model
          WHERE d <= :maxDistance
          ORDER BY d ASC, auth.vid ASC LIMIT :pool`)
          .all({ ...params, qv: encodeVector(queryVector), model: embedder.model, maxDistance: maxVectorDistance })
          .map((row) => Number(row.vid)));
      }
      const fused = fuseRrf(lists);
      if (fused.length === 0) return [];
      // Final verification against the latest state, re-reading authoritative rows.
      const ids = fused.map(([vid]) => vid);
      const verified = sql(store, `${cte.text}
        SELECT ${RESULT_COLUMNS} FROM auth
        JOIN mem_versions v ON v.vid = auth.vid
        JOIN mem_facts f ON f.fact_id = auth.fact_id
        WHERE auth.vid IN (SELECT value FROM json_each(:ids))`)
        .all({ ...params, ids: JSON.stringify(ids) });
      const byVid = new Map(verified.map((row) => [Number(row.vid), row]));
      const results = [];
      for (const [vid, rrf] of fused) {
        const row = byVid.get(vid);
        if (!row) continue;
        // Evidence quality nudges ties; it never overrides authorization.
        const quality = Number(row.confidence) * (row.epistemic === 'fact' ? 1 : 0.8);
        results.push(rowToResult(row, { score: rrf * (0.75 + 0.25 * quality), rrf, purpose }));
      }
      results.sort((a, b) => b.score - a.score || a.vid - b.vid);
      return results.slice(0, limit);
    });
  }

  /**
   * Read one fact. asOfMs selects the transaction-time snapshot ("what did we
   * believe at T"); validAtMs selects valid time ("what was true at T").
   * Authorization and deletion are judged on the LATEST state regardless.
   */
  function read(factId, { purpose = 'retrieval', asOfMs = null, validAtMs = null, includeCandidates = true } = {}) {
    return freshRead(store, () => {
      const params = { ...base(purpose), factId: String(factId) };
      const auth = sql(store, `SELECT f.fact_id FROM mem_facts f
        WHERE f.fact_id = :factId AND ${statusFilter(includeCandidates)} AND ${AUTHORIZED_FACT_SQL}`).get(params);
      if (!auth) return null;
      const tx = asOfMs == null ? null : txAt(store, asOfMs);
      if (asOfMs != null && tx === 0) return null;
      const validAt = validAtMs ?? asOfMs ?? params.now;
      const row = sql(store, `SELECT ${RESULT_COLUMNS} FROM mem_versions v JOIN mem_facts f ON f.fact_id = v.fact_id
        WHERE v.fact_id = :factId
          AND (:tx IS NULL AND v.tx_to IS NULL OR :tx IS NOT NULL AND v.tx_from <= :tx AND (v.tx_to IS NULL OR v.tx_to > :tx))
          AND v.valid_from_ms <= :validAt AND (v.valid_to_ms IS NULL OR v.valid_to_ms > :validAt)
        ORDER BY v.vid DESC LIMIT 1`).get({ ...params, tx, validAt });
      return row ? rowToResult(row, { purpose }) : null;
    });
  }

  /** All recorded versions (audit view), still gated by latest authorization. */
  function history(factId, { purpose = 'retrieval' } = {}) {
    return freshRead(store, () => {
      const params = { ...base(purpose), factId: String(factId) };
      const auth = sql(store, `SELECT 1 FROM mem_facts f WHERE f.fact_id = :factId
        AND f.status IN ('active','candidate') AND ${AUTHORIZED_FACT_SQL}`).get(params);
      if (!auth) return [];
      return sql(store, `SELECT ${RESULT_COLUMNS} FROM mem_versions v JOIN mem_facts f ON f.fact_id = v.fact_id
        WHERE v.fact_id = :factId ORDER BY v.vid`).all(params).map((row) => rowToResult(row));
    });
  }

  /** L2 raw records (sessions, tool calls, logs) for evidence lookup. */
  function sessionSearch(query, options = {}) {
    return search(query, { ...options, layers: ['L2'], includeCandidates: false });
  }

  /** L0 core memory for context injection, deterministic order for cache stability. */
  function listCore({ scopes = [] } = {}) {
    return freshRead(store, () => {
      const cte = authorizedCte({ layers: ['L0'], includeCandidates: false, scopes });
      return sql(store, `${cte.text}
        SELECT ${RESULT_COLUMNS} FROM auth
        JOIN mem_versions v ON v.vid = auth.vid JOIN mem_facts f ON f.fact_id = auth.fact_id
        ORDER BY f.scope_type, f.scope_id, f.created_tx, f.fact_id`)
        .all({ ...base('context_injection'), ...cte.params })
        .map((row) => rowToResult(row, { purpose: 'context_injection' }));
    });
  }

  /** Visible facts for derived exports (Markdown view). */
  function list({ purpose = 'retrieval', layers = ['L0', 'L1'], scopes = [], includeCandidates = false } = {}) {
    return freshRead(store, () => {
      const cte = authorizedCte({ layers, includeCandidates, scopes });
      return sql(store, `${cte.text}
        SELECT ${RESULT_COLUMNS} FROM auth
        JOIN mem_versions v ON v.vid = auth.vid JOIN mem_facts f ON f.fact_id = auth.fact_id
        ORDER BY f.scope_type, f.scope_id, f.layer, f.created_tx, f.fact_id`)
        .all({ ...base(purpose), ...cte.params })
        .map((row) => rowToResult(row, { purpose }));
    });
  }

  return { principal, search, read, history, sessionSearch, listCore, list };
}

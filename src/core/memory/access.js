// Controlled access layer: the only read path for memory and its derived
// views (FTS index, L0 snapshot, Markdown export, tools).
//
// Invariants (Bruce t78u + diagram blocks 4, 6, 7, 9):
// - Each call opens a fresh short read transaction (freshRead); nothing is
//   cached across calls, so deletes/revokes are visible on the next read.
// - Authorization (ACL + scope purpose grant + per-item deny + tombstone +
//   status) is a SQL predicate applied BEFORE ORDER BY bm25 LIMIT k.
// - FTS rows only rank vids; every returned field is re-read from the
//   authoritative tables and joined to the current version, so a stale index
//   row can never surface a deleted or superseded version.
// - Permission and deletion are always judged on the latest state, even for
//   historical (as-of) version reads.
// - Scope precedence: when a project memory and a user memory say the same
//   thing (same semantic key or content), the project one wins.

import { freshRead, sql, txAt } from './db.js';
import { toFtsQuery } from './text.js';

export const PURPOSES = Object.freeze(['retrieval', 'context_injection', 'consolidation', 'cross_session']);
const READ_ROLES = "('owner','editor','reader')";

/**
 * SQL predicate over alias f (mem_facts). Params: principal, purpose.
 * Deny wins: the scope must grant the purpose, and no per-item deny may exist.
 * Revoking the scope grant therefore hides every item in it.
 */
export const AUTHORIZED_FACT_SQL = `
  NOT EXISTS (SELECT 1 FROM mem_tombstones t WHERE t.fact_id = f.fact_id)
  AND f.scope_type IN ('user','project')
  AND EXISTS (
    SELECT 1 FROM mem_acl a
    WHERE a.principal = :principal AND a.scope_type = f.scope_type AND a.scope_id = f.scope_id
      AND a.revoked_tx IS NULL AND a.role IN ${READ_ROLES}
  )
  AND EXISTS (
    SELECT 1 FROM mem_purpose_grants g
    WHERE g.revoked_tx IS NULL AND g.effect = 'allow' AND g.purpose = :purpose
      AND g.fact_id IS NULL AND g.scope_type = f.scope_type AND g.scope_id = f.scope_id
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
    params[`si${index}`] = String(scope.id);
    return `(f.scope_type = :st${index} AND f.scope_id = :si${index})`;
  });
  return { clause: `(${parts.join(' OR ')})`, params };
}

// A user fact is shadowed by a live, authorized project fact in view with the
// same semantic key or content. Done in SQL, before ranking: filtering only
// the fetched pool let the user entry through whenever the project entry
// ranked outside it.
function projectShadowClause(scopes) {
  const projects = (scopes || []).filter((scope) => scope.type === 'project');
  if (!projects.length) return { clause: '', params: {} };
  const params = {};
  const ids = projects.map((scope, index) => { params[`ps${index}`] = String(scope.id); return `:ps${index}`; });
  const authorizedP = AUTHORIZED_FACT_SQL.replace(/\bf\./g, 'p.');
  return {
    params,
    clause: `AND NOT (f.scope_type = 'user' AND EXISTS (
      SELECT 1 FROM mem_facts p JOIN mem_versions pv ON pv.fact_id = p.fact_id AND pv.tx_to IS NULL AND pv.valid_to_ms IS NULL
      WHERE p.scope_type = 'project' AND p.scope_id IN (${ids.join(',')}) AND p.status = 'active'
        AND ((f.semantic_key <> '' AND p.semantic_key = f.semantic_key) OR pv.content_hash = v.content_hash)
        AND ${authorizedP}
    ))`
  };
}

function authorizedCte({ layers, includeCandidates, scopes }) {
  const layerList = (layers || []).filter((layer) => /^L[012]$/.test(layer));
  const scope = scopeFilter(scopes);
  const shadow = projectShadowClause(scopes);
  return {
    params: { ...scope.params, ...shadow.params },
    text: `
      WITH auth AS (
        SELECT v.vid, f.fact_id FROM mem_facts f
        JOIN mem_versions v ON v.fact_id = f.fact_id AND v.tx_to IS NULL
        WHERE ${statusFilter(includeCandidates)}
          ${layerList.length ? `AND f.layer IN (${layerList.map((l) => `'${l}'`).join(',')})` : ''}
          AND ${scope.clause}
          AND v.valid_from_ms <= :now AND (v.valid_to_ms IS NULL OR v.valid_to_ms > :now)
          AND ${AUTHORIZED_FACT_SQL}
          ${shadow.clause}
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
    pinned: Boolean(row.pinned),
    semanticKey: row.semantic_key || '',
    contentHash: row.content_hash,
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
    disputed: Number(row.disputed || 0) === 1,
    disputeNote: row.dispute_note || '',
    ...extra
  };
}

const RESULT_COLUMNS = `
  v.vid, v.version, v.content, v.summary, v.epistemic, v.confidence, v.source_kind, v.source_ref,
  v.evidence_json, v.valid_from_ms, v.valid_to_ms, v.tx_from, v.tx_to, v.content_hash,
  f.fact_id, f.revision, f.scope_type, f.scope_id, f.category, f.layer, f.status, f.semantic_key,
  f.hit_count, f.confirm_count, f.updated_tx, f.disputed, f.dispute_note, f.last_used_ms, f.pinned`;

/** Project beats user when both carry the same semantic key or content. Order is preserved. */
export function preferProjectScope(items) {
  const projectKeys = new Set();
  for (const item of items) {
    if (item.scope.type !== 'project') continue;
    if (item.semanticKey) projectKeys.add(`k:${item.semanticKey}`);
    projectKeys.add(`h:${item.contentHash}`);
  }
  return items.filter((item) => item.scope.type === 'project'
    || !((item.semanticKey && projectKeys.has(`k:${item.semanticKey}`)) || projectKeys.has(`h:${item.contentHash}`)));
}

/**
 * @param {object} store
 * @param {{ principal: string, defaultScopes?: {type:string,id:string}[] }} options
 *   defaultScopes: what a call without explicit scopes may see (current project + user).
 */
export function createMemoryAccess(store, { principal, defaultScopes = [], indexAliases = true } = {}) {
  if (!principal) throw new Error('memory access needs a principal');
  const base = (purpose) => ({ principal, purpose, now: store.now() });
  const resolveScopes = (scopes) => (Array.isArray(scopes) && scopes.length ? scopes : defaultScopes);

  /** BM25 over FTS5. Authorization filters inside the ranked query, before LIMIT. */
  function search(query, { k = 5, purpose = 'retrieval', layers = ['L0', 'L1'], scopes, includeCandidates = false,
    turn = false, originalQuery = query } = {}) {
    if (!PURPOSES.includes(purpose)) throw new Error(`unknown purpose: ${purpose}`);
    const limit = Math.max(1, Math.min(50, Number(k) || 5));
    const match = toFtsQuery(query, { turn });
    if (!match) return [];
    return freshRead(store, () => {
      const cte = authorizedCte({ layers, includeCandidates, scopes: resolveScopes(scopes) });
      // Over-fetch a little so project-over-user dedupe can still return k.
      const ranked = (table, terms) => sql(store, `${cte.text}
        SELECT ${RESULT_COLUMNS}, bm25(${table}) AS rank
        FROM ${table} JOIN auth ON auth.vid = ${table}.rowid
        JOIN mem_versions v ON v.vid = auth.vid JOIN mem_facts f ON f.fact_id = auth.fact_id
        WHERE ${table} MATCH :match
        ORDER BY rank, v.vid LIMIT :pool`)
        .all({ ...base(purpose), ...cte.params, match: terms, pool: limit * 2 });
      const rows = ranked('mem_fts', match);
      // Don't match a generated synonym to another generated synonym.
      const aliasMatch = originalQuery === query ? match : toFtsQuery(originalQuery, { turn });
      if (indexAliases && aliasMatch && purpose === 'retrieval' && layers.includes('L1')) {
        // Both indexes pass the very same scope, time and authorization CTE.
        // Hints may improve rank but never become the returned evidence.
        const direct = new Map(rows.map(row => [row.vid, row]));
        for (const row of ranked('mem_alias_fts', aliasMatch)) {
          const current = direct.get(row.vid);
          row.rank *= 0.7;
          if (current) current.rank += row.rank;
          else rows.push(row);
        }
        rows.sort((a, b) => a.rank - b.rank || a.vid - b.vid);
      }
      const results = rows.map((row) => rowToResult(row, { score: -Number(row.rank), purpose }));
      return preferProjectScope(results).slice(0, limit);
    });
  }

  /**
   * Read one fact. asOfMs selects the transaction-time snapshot ("what did we
   * believe at T"); validAtMs selects valid time ("what was true at T").
   * Authorization and deletion are judged on the LATEST state regardless.
   */
  function read(factId, { purpose = 'retrieval', asOfMs = null, validAtMs = null, includeCandidates = true, scopes } = {}) {
    return freshRead(store, () => {
      const scope = scopeFilter(resolveScopes(scopes));
      const params = { ...base(purpose), ...scope.params, factId: String(factId) };
      const auth = sql(store, `SELECT f.fact_id FROM mem_facts f
        WHERE f.fact_id = :factId AND ${statusFilter(includeCandidates)} AND ${scope.clause}
          AND ${AUTHORIZED_FACT_SQL}`).get(params);
      if (!auth) return null;
      const tx = asOfMs == null ? null : txAt(store, asOfMs);
      if (asOfMs != null && tx === 0) return null;
      const validAt = validAtMs ?? asOfMs ?? params.now;
      const row = sql(store, `SELECT ${RESULT_COLUMNS} FROM mem_versions v JOIN mem_facts f ON f.fact_id = v.fact_id
        WHERE v.fact_id = :factId
          AND (:tx IS NULL AND v.tx_to IS NULL OR :tx IS NOT NULL AND v.tx_from <= :tx AND (v.tx_to IS NULL OR v.tx_to > :tx))
          AND v.valid_from_ms <= :validAt AND (v.valid_to_ms IS NULL OR v.valid_to_ms > :validAt)
        ORDER BY v.vid DESC LIMIT 1`).get({ factId: params.factId, tx, validAt });
      return row ? rowToResult(row, { purpose }) : null;
    });
  }

  /** All recorded versions (audit view), still gated by latest authorization. */
  function history(factId, { purpose = 'retrieval', scopes } = {}) {
    return freshRead(store, () => {
      const scope = scopeFilter(resolveScopes(scopes));
      const params = { ...base(purpose), ...scope.params, factId: String(factId) };
      const auth = sql(store, `SELECT 1 FROM mem_facts f WHERE f.fact_id = :factId
        AND f.status IN ('active','candidate') AND ${scope.clause} AND ${AUTHORIZED_FACT_SQL}`).get(params);
      if (!auth) return [];
      return sql(store, `SELECT ${RESULT_COLUMNS} FROM mem_versions v JOIN mem_facts f ON f.fact_id = v.fact_id
        WHERE v.fact_id = :factId ORDER BY v.vid`).all({ factId: params.factId }).map((row) => rowToResult(row));
    });
  }

  /** L2 raw records (sessions, tool calls, logs) for evidence lookup. */
  function sessionSearch(query, options = {}) {
    return search(query, { ...options, layers: ['L2'], includeCandidates: false });
  }

  /** L0 core memory for context injection, deterministic order for cache stability. */
  function listCore({ scopes } = {}) {
    return freshRead(store, () => {
      const cte = authorizedCte({ layers: ['L0'], includeCandidates: false, scopes: resolveScopes(scopes) });
      const items = sql(store, `${cte.text}
        SELECT ${RESULT_COLUMNS} FROM auth
        JOIN mem_versions v ON v.vid = auth.vid JOIN mem_facts f ON f.fact_id = auth.fact_id
        WHERE f.disputed = 0 -- a disputed fact is never injected; it waits for review
        ORDER BY CASE f.scope_type WHEN 'project' THEN 0 ELSE 1 END, f.scope_id, f.created_tx, f.fact_id`)
        .all({ ...base('context_injection'), ...cte.params })
        .map((row) => rowToResult(row, { purpose: 'context_injection' }));
      return preferProjectScope(items);
    });
  }

  /** Visible facts for derived exports (Markdown view). */
  function list({ purpose = 'retrieval', layers = ['L0', 'L1'], scopes, includeCandidates = false } = {}) {
    return freshRead(store, () => {
      const cte = authorizedCte({ layers, includeCandidates, scopes: resolveScopes(scopes) });
      return sql(store, `${cte.text}
        SELECT ${RESULT_COLUMNS} FROM auth
        JOIN mem_versions v ON v.vid = auth.vid JOIN mem_facts f ON f.fact_id = auth.fact_id
        ORDER BY f.scope_type, f.scope_id, f.layer, f.created_tx, f.fact_id`)
        .all({ ...base(purpose), ...cte.params })
        .map((row) => rowToResult(row, { purpose }));
    });
  }

  return { principal, defaultScopes, search, read, history, sessionSearch, listCore, list };
}

import {
  applyMemoryMaintenance,
  getMemoryBucketMaintenance,
  listMemories,
  listInbox,
  archiveEntry,
  isForgottenMemory,
  promoteMemory
} from './memory-store.js';
import { writeDreamAuditReport } from './dream-audit.js';
import { evaluateInboxBatch, evaluateMemoryMaintenance } from './dream-evaluator.js';
import { chooseMemoryLifecycle, normalizeMemoryScope } from './memory-policy.js';
import { incrementMemoryMetric } from './memory-metrics.js';

import { randomUUID } from 'node:crypto';
import { getGlobalDatabase } from './sqlite-database.js';

let dreamConsolidationRunning = false;
const DREAM_LEASE_MS = 30 * 60_000;

// The in-process flag does not stop the Web server and a TUI (or two TUIs)
// from consolidating the same buckets at once. A lease row in the shared
// global DB does; an expired lease (crashed holder) can be taken over.
function acquireDreamLease() {
  const owner = `${process.pid}:${randomUUID()}`;
  try {
    const db = getGlobalDatabase();
    db.exec('CREATE TABLE IF NOT EXISTS dream_lease (name TEXT PRIMARY KEY, owner TEXT NOT NULL, expires_at INTEGER NOT NULL)');
    const now = Date.now();
    const result = db.prepare(`INSERT INTO dream_lease (name, owner, expires_at) VALUES ('dream', ?, ?)
      ON CONFLICT(name) DO UPDATE SET owner = excluded.owner, expires_at = excluded.expires_at
      WHERE dream_lease.expires_at < ?`).run(owner, now + DREAM_LEASE_MS, now);
    if (Number(result.changes) === 0) return null;
    return () => {
      try { db.prepare("DELETE FROM dream_lease WHERE name = 'dream' AND owner = ?").run(owner); } catch { /* expires */ }
    };
  } catch {
    return () => {}; // no shared DB: fall back to the in-process flag
  }
}

function normalizeText(value) {
  return String(value || '').trim().toLowerCase();
}

// Exact (normalized) match only. A substring test treated "use pnpm" as known
// when a memory said "never use pnpm in CI" and archived the new entry.
function memoryMatchesEntry(memory, summaryKey, detailsKey) {
  const content = normalizeText(memory?.content);
  const summary = normalizeText(memory?.summary);
  return summary === summaryKey || content === summaryKey || (Boolean(detailsKey) && content === detailsKey);
}

function maintenanceScopes(scopeFilter) {
  const scope = normalizeText(scopeFilter);
  if (!scope) return ['user', 'global', 'project'];
  const normalized = normalizeMemoryScope(scope, { fallback: '' });
  if (['user', 'global', 'project'].includes(normalized)) return [normalized];
  return ['user', 'global', 'project'];
}

function uniqueStrings(values = []) {
  return [...new Set(values.map((value) => String(value || '').trim()).filter(Boolean))];
}

function mergeConsolidationEvidence(sourceItems) {
  return {
    type: 'dream-consolidation',
    sourceMemoryIds: sourceItems.map((item) => item.id),
    sourceEvidence: sourceItems.map((item) => ({
      memoryId: item.id,
      evidence: item.evidence && typeof item.evidence === 'object' ? item.evidence : {}
    }))
  };
}

export function applyMemoryMaintenancePlan(items = [], plan = {}) {
  const sourceItems = Array.isArray(items) ? items : [];
  const byId = new Map(sourceItems.map((item) => [String(item.id), item]));
  const nextById = new Map(byId);
  const applied = { promotions: [], staleness: [], consolidations: [], archives: [] };

  for (const action of Array.isArray(plan?.staleness) ? plan.staleness : []) {
    const memory = nextById.get(String(action?.memoryId || ''));
    if (!memory || memory.pinned || action?.action !== 'extend') continue;
    const extendDays = Math.min(3650, Math.max(1, Math.floor(Number(action.extendDays) || 0)));
    const previousDays = Math.max(0, Math.floor(Number(memory.expectedValidDays) || 0));
    nextById.set(memory.id, { ...memory, expectedValidDays: previousDays + extendDays });
    applied.staleness.push({ memoryId: memory.id, action: 'extend', extendDays });
  }

  const consumed = new Set();
  for (const action of Array.isArray(plan?.consolidations) ? plan.consolidations : []) {
    const sourceIds = uniqueStrings(action?.sourceIds || []);
    const sources = sourceIds.map((id) => nextById.get(id)).filter(Boolean);
    if (sources.length < 2 || sources.length !== sourceIds.length || sources.some((item) => consumed.has(item.id))) continue;
    const result = action?.result || {};
    const content = String(result.content || '').trim();
    if (!content) continue;
    const first = sources[0];
    const commonSemanticKey = sources.every((item) => item.semanticKey && item.semanticKey === first.semanticKey)
      ? first.semanticKey
      : '';
    const consolidated = {
      ...result,
      content,
      scope: first.scope,
      family: first.family,
      semanticKey: result.semanticKey || commonSemanticKey,
      source: 'dream-consolidation',
      pinned: result.pinned === true || sources.some((item) => item.pinned),
      tags: uniqueStrings(sources.flatMap((item) => item.tags || [])),
      evidence: mergeConsolidationEvidence(sources),
      hitCount: sources.reduce((sum, item) => sum + Number(item.hitCount || 0), 0),
      accessCount: sources.reduce((sum, item) => sum + Number(item.accessCount || 0), 0),
      confirmationCount: sources.reduce((sum, item) => sum + Number(item.confirmationCount || 0), 0),
      successCount: sources.reduce((sum, item) => sum + Number(item.successCount || 0), 0),
      failureCount: sources.reduce((sum, item) => sum + Number(item.failureCount || 0), 0),
      createdAt: sources.map((item) => item.createdAt).filter(Boolean).sort()[0],
      updatedAt: new Date().toISOString()
    };
    for (const source of sources) {
      consumed.add(source.id);
      nextById.delete(source.id);
    }
    const resultId = `dream:${sourceIds.join('+')}`;
    nextById.set(resultId, { ...consolidated, id: resultId });
    applied.consolidations.push({ sourceIds, result: consolidated });
  }

  for (const action of Array.isArray(plan?.archives) ? plan.archives : []) {
    const memory = nextById.get(String(action?.memoryId || ''));
    if (!memory || memory.pinned) continue;
    nextById.delete(memory.id);
    applied.archives.push({ memoryId: memory.id, reason: String(action.reason || 'archived') });
  }

  return { items: [...nextById.values()], applied };
}

async function runMemoryMaintenance({
  dryRun = false,
  scope = null,
  workspaceRoot = process.cwd(),
  config = {}
} = {}) {
  const reports = [];
  const filesChanged = [];

  for (const memoryScope of maintenanceScopes(scope)) {
    const maintenance = await getMemoryBucketMaintenance({ scope: memoryScope, workspaceRoot });
    const items = await listMemories({ scope: memoryScope, workspaceRoot });
    if (items.length === 0) {
      reports.push({ scope: memoryScope, skipped: true, reason: 'empty' });
      continue;
    }
    if (maintenance.fresh) {
      reports.push({ scope: memoryScope, skipped: true, reason: 'already-maintained', itemCount: items.length });
      continue;
    }

    const evaluated = dryRun
      ? { promotions: [], staleness: [], consolidations: [], archives: [] }
      : await evaluateMemoryMaintenance({ scope: memoryScope, items, config, workspaceRoot });
    if (evaluated.error) {
      reports.push({ scope: memoryScope, skipped: true, reason: `maintenance-error: ${evaluated.error}`, itemCount: items.length });
      continue;
    }
    const { items: nextItems, applied } = applyMemoryMaintenancePlan(items, evaluated);
    const changed =
      JSON.stringify(nextItems.map((item) => [item.id, item.kind, item.content, item.summary, item.lifecycle || '', item.expectedValidDays || 0])) !==
      JSON.stringify(items.map((item) => [item.id, item.kind, item.content, item.summary, item.lifecycle || '', item.expectedValidDays || 0]));

    let committed = applied;
    if (!dryRun) {
      // Diff against the live bucket; never write back the stale snapshot.
      committed = await applyMemoryMaintenance({
        scope: memoryScope,
        baseItems: items,
        applied,
        workspaceRoot,
        markMaintained: true
      });
      filesChanged.push({
        file: memoryScope === 'project' ? 'memory/project/*.json' : `memory/${memoryScope}.json`,
        why: changed
          ? `LLM-maintained ${items.length} item(s) into ${nextItems.length} item(s)`
          : `Marked ${items.length} item(s) as maintained`
      });
      const invalidatedCount = committed.archives.length
        + committed.consolidations.reduce((sum, action) => sum + action.sourceIds.length, 0);
      if (invalidatedCount) {
        incrementMemoryMetric({ name: 'archive_count', scope: memoryScope, workspaceRoot, delta: invalidatedCount });
        incrementMemoryMetric({ name: 'invalidated_memory_count', scope: memoryScope, workspaceRoot, delta: invalidatedCount });
      }
    }

    reports.push({
      scope: memoryScope,
      skipped: false,
      before: items.length,
      after: nextItems.length,
      changed,
      promotions: applied.promotions,
      staleness: committed.staleness,
      consolidations: committed.consolidations,
      archives: committed.archives,
      ...(committed.skipped?.length ? { skippedConflicts: committed.skipped } : {}),
      dryRun
    });
  }

  return { reports, filesChanged };
}

export async function runDreamConsolidation({
  dryRun = false,
  scope = null,
  workspaceRoot = process.cwd(),
  config = {},
  writeAudit = true
} = {}) {
  if (config?.memory?.enabled === false) {
    return {
      ok: true,
      skipped: true,
      reason: 'disabled',
      dryRun,
      timestamp: new Date().toISOString(),
      candidatesGenerated: 0,
      promotions: [],
      rejections: [],
      archives: [],
      maintenance: []
    };
  }
  const releaseLease = dreamConsolidationRunning ? null : acquireDreamLease();
  if (dreamConsolidationRunning || !releaseLease) {
    return {
      ok: true,
      skipped: true,
      reason: 'dream-already-running',
      dryRun,
      timestamp: new Date().toISOString(),
      candidatesGenerated: 0,
      promotions: [],
      rejections: [],
      archives: [],
      maintenance: []
    };
  }
  dreamConsolidationRunning = true;
  try {
  const scopeFilter = scope || null;
  const inbox = await listInbox({ scope: scopeFilter });

  const [globalMemories, userMemories, projectMemories] = await Promise.all([
    listMemories({ scope: 'global', workspaceRoot }),
    listMemories({ scope: 'user', workspaceRoot }),
    listMemories({ scope: 'project', workspaceRoot })
  ]);
  const projectMemoryCache = new Map([[String(workspaceRoot), projectMemories]]);
  const isForgottenEntry = (entry, scope) => {
    const normalized = normalizeMemoryScope(scope || 'project', { fallback: 'project' });
    try {
      return isForgottenMemory({
        scope: normalized,
        workspaceRoot: normalized === 'project' ? String(entry.projectDir || workspaceRoot) : workspaceRoot,
        content: entry.details,
        summary: entry.summary,
        semanticKey: entry.semanticKey
      });
    } catch {
      return false;
    }
  };
  const knownForEntry = async (entry) => {
    const entryScope = normalizeMemoryScope(entry?.scope, { fallback: 'project' });
    if (entryScope === 'user') return userMemories;
    if (entryScope === 'global') return globalMemories;
    const entryRoot = String(entry?.projectDir || workspaceRoot);
    if (!projectMemoryCache.has(entryRoot)) {
      projectMemoryCache.set(
        entryRoot,
        await listMemories({ scope: 'project', workspaceRoot: entryRoot }).catch(() => [])
      );
    }
    return projectMemoryCache.get(entryRoot);
  };

  const promotions = [];
  const rejections = [];
  const archives = [];
  const filesRead = ['memory/inbox/*', 'memory/global.json', 'memory/user.json', 'memory/project/*.json'];
  const filesChanged = [];

  /* ── Phase 1: 规则预过滤（快速剔除明显垃圾） ─────────────────── */
  const candidates = [];
  const seen = new Map();

  for (const entry of inbox) {
    const summaryKey = normalizeText(entry.summary);
    const semanticKey = normalizeText(entry.semanticKey);
    const duplicateKey = semanticKey ? `semantic:${semanticKey}` : `summary:${summaryKey}`;
    if (!summaryKey) {
      if (!dryRun) await archiveEntry(entry, 'invalid-summary', 'Summary is empty after normalization');
      archives.push({ summary: String(entry.summary || ''), reason: 'invalid-summary' });
      continue;
    }

    if (seen.has(duplicateKey)) {
      if (!dryRun) await archiveEntry(entry, 'duplicate', `Duplicate of ${seen.get(duplicateKey)}`);
      archives.push({ summary: entry.summary, reason: 'duplicate' });
      continue;
    }
    seen.set(duplicateKey, entry.id);

    const knownMemories = await knownForEntry(entry);
    const alreadyKnown = knownMemories.some((memory) =>
      (semanticKey && normalizeText(memory?.semanticKey) === semanticKey) || memoryMatchesEntry(memory, summaryKey, normalizeText(entry.details))
    );
    if (alreadyKnown) {
      if (!dryRun) await archiveEntry(entry, 'already-known', 'Already present in memory');
      rejections.push({ summary: entry.summary, reason: 'already-known' });
      continue;
    }

    if (isForgottenEntry(entry, entry.scope)) {
      if (!dryRun) await archiveEntry(entry, 'previously-forgotten', 'The user forgot this memory');
      rejections.push({ summary: entry.summary, reason: 'previously-forgotten' });
      continue;
    }

    candidates.push(entry);
  }

  if (candidates.length > 0) {
    /* ── Phase 2: LLM 批量评估（质量门控 + scope 分类 + 内容提炼） ── */
    const llmResults = dryRun
      ? candidates.map((e) => ({ id: e.id, action: 'keep', scope: 'global', kind: e.type || 'observation', content: e.details || e.summary, summary: e.summary, confidence: 0.9 }))
      : await evaluateInboxBatch({ entries: candidates, config, workspaceRoot });

    const resultMap = new Map(llmResults.map((r) => [r.id, r]));

    /* ── Phase 3: 按评估结果 promote 或 archive ─────────────────── */
    for (const entry of candidates) {
      const evaluation = resultMap.get(entry.id);

      if (evaluation?.action === 'retry') {
        rejections.push({ summary: entry.summary, reason: evaluation.reason || 'evaluator-unavailable' });
        continue;
      }

      if (!evaluation || evaluation.action === 'discard') {
        const reason = evaluation?.reason || 'LLM discarded';
        if (!dryRun) await archiveEntry(entry, 'discarded-by-evaluator', reason);
        rejections.push({ summary: entry.summary, reason: `evaluator-discard: ${reason}` });
        continue;
      }

      // No scope from the evaluator: keep the entry's own scope. Defaulting to
      // global leaked project-only facts into every project.
      const promoteScope = normalizeMemoryScope(evaluation.scope || entry.scope || 'project', { fallback: 'project' });
      const lifecycle = chooseMemoryLifecycle(evaluation.kind);
      const enrichedEntry = {
        ...entry,
        /* 用 LLM 提炼后的内容覆盖原始报错 */
        summary: evaluation.summary || entry.summary,
        details: evaluation.content || entry.details || entry.summary,
        type: evaluation.kind || entry.type || 'observation',
        family: evaluation.family || entry.family
      };

      if (isForgottenEntry(enrichedEntry, promoteScope)) {
        if (!dryRun) await archiveEntry(entry, 'previously-forgotten', 'The user forgot this memory');
        rejections.push({ summary: entry.summary, reason: 'previously-forgotten' });
        continue;
      }

      if (!dryRun) {
        try {
          const promotionWorkspaceRoot = promoteScope === 'project'
            ? String(entry.projectDir || workspaceRoot)
            : workspaceRoot;
          await promoteMemory({
            entry: enrichedEntry,
            scope: promoteScope,
            lifecycle,
            workspaceRoot: promotionWorkspaceRoot,
            config,
            confidence: evaluation.confidence || 0.8
          });
          filesChanged.push({ file: `memory/${promoteScope}.json`, why: `Promoted "${enrichedEntry.summary}" as ${lifecycle} (${promoteScope})` });
          promotions.push({ summary: enrichedEntry.summary, scope: promoteScope, lifecycle, rationale: evaluation.kind, confidence: evaluation.confidence });
        } catch (error) {
          const reason = String(error?.message || error || 'promotion failed').slice(0, 180);
          await archiveEntry(entry, 'promotion-failed', reason);
          rejections.push({ summary: entry.summary, reason: `promotion-failed: ${reason}` });
          archives.push({ summary: entry.summary, reason: 'promotion-failed' });
        }
        continue;
      }

      promotions.push({ summary: enrichedEntry.summary, scope: promoteScope, lifecycle, rationale: evaluation.kind, confidence: evaluation.confidence, dryRun: true });
    }
  }

  const maintenance = await runMemoryMaintenance({ dryRun, scope: scopeFilter, workspaceRoot, config });
  filesChanged.push(...maintenance.filesChanged);

  const report = {
    timestamp: new Date().toISOString(),
    filesRead,
    filesChanged,
    candidatesGenerated: inbox.length,
    promotions,
    rejections,
    archives,
    maintenance: maintenance.reports,
    ...(inbox.length === 0 ? { message: 'No inbox entries to consolidate; maintained existing memory buckets.' } : {})
  };

  if (!dryRun && writeAudit) {
    const reportPath = await writeDreamAuditReport(report);
    report.auditReport = reportPath;
  }

  return { ok: true, dryRun, ...report };
  } finally {
    dreamConsolidationRunning = false;
    releaseLease();
  }
}

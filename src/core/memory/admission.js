// Memory Admission (diagram block 1). The LLM extractor is pluggable and
// deferred; this module is the deterministic gate every extracted candidate
// passes before the worker may write it.

import { isSensitiveMemoryContent, normalizeMemoryText } from '../memory-policy.js';

export const ADMISSION_CATEGORIES = Object.freeze(['preference', 'decision', 'domain', 'experience']);
const CHATTER = /^(ok|okay|thanks|thank you|好的|谢谢|收到|嗯|行)[.!。！]*$/i;

function sameScope(a, b) {
  return a && b && a.type === b.type && String(a.id) === String(b.id);
}

/**
 * @param {object[]} candidates  extractor output
 * @param {{ allowedScopes: {type,id}[], minChars?: number, maxChars?: number }} context
 * @returns {{ admitted: object[], rejected: { candidate: object, reason: string }[] }}
 */
export function admitCandidates(candidates = [], { allowedScopes = [], minChars = 6, maxChars = 2000 } = {}) {
  const admitted = [];
  const rejected = [];
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    const reject = (reason) => rejected.push({ candidate, reason });
    const content = normalizeMemoryText(candidate?.content);
    const summary = normalizeMemoryText(candidate?.summary).slice(0, 120);
    const category = String(candidate?.category || '');
    if (!ADMISSION_CATEGORIES.includes(category)) { reject('category'); continue; }
    if (content.length < minChars || content.length > maxChars || CHATTER.test(content)) { reject('low_value'); continue; }
    if (isSensitiveMemoryContent(`${summary} ${content}`)) { reject('sensitive'); continue; }
    const scope = candidate?.scope;
    if (!allowedScopes.some((allowed) => sameScope(allowed, scope))) { reject('scope'); continue; }
    const evidence = (Array.isArray(candidate?.evidence) ? candidate.evidence : [])
      .filter((item) => item && String(item.ref || '').trim())
      .map((item) => ({ kind: String(item.kind || 'session'), ref: String(item.ref), quote: normalizeMemoryText(item.quote).slice(0, 240), factId: item.factId ? String(item.factId) : undefined }));
    if (evidence.length === 0) { reject('no_evidence'); continue; }
    // Facts must be grounded in something the user said or a tool observed;
    // anything the model concluded on its own is an inference.
    const grounded = evidence.some((item) => ['user_message', 'tool_result'].includes(item.kind));
    const epistemic = candidate?.epistemic === 'fact' && grounded ? 'fact' : 'inference';
    const rawConfidence = Number(candidate?.confidence);
    const confidence = Math.min(epistemic === 'fact' ? 0.9 : 0.6, Number.isFinite(rawConfidence) ? rawConfidence : 0.6);
    admitted.push({
      category,
      scope: { type: scope.type, id: String(scope.id) },
      content,
      summary,
      epistemic,
      confidence,
      evidence,
      semanticKey: normalizeMemoryText(candidate?.semanticKey).toLowerCase().slice(0, 120),
      // Explicit user statements land active; everything else waits for Reflection.
      status: epistemic === 'fact' && evidence.some((item) => item.kind === 'user_message') ? 'active' : 'candidate',
      source: { kind: 'extraction', ref: evidence[0].ref }
    });
  }
  return { admitted, rejected };
}

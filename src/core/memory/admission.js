// Memory Admission (diagram block 1). The LLM extractor is pluggable; this
// module is the deterministic gate every extracted candidate passes before
// the worker may write it, including scope classification:
//   repo / file / architecture specific  -> project
//   everything else                      -> user (personal)
//   mixed or contradicting signals       -> project scope, status candidate,
//                                           scope_pending = 1 (a human decides)

import { isSensitiveMemoryContent, normalizeMemoryText } from '../memory-policy.js';

export const ADMISSION_CATEGORIES = Object.freeze(['preference', 'decision', 'domain', 'experience']);
// Statements about the assistant or the memory system itself are not
// knowledge about the user or the project (seen in the DeepSeek e2e run).
const META = /\bthe assistant\b|\bassistant (has|can|cannot|can't|should|will|must)\b|\b(stored|saved|store|save|kept|keep|remember(ed)?)\b[^.]{0,20}\bin (the )?memory\b|\bmemory (system|tool|tools|entries|entry)\b/i;
const CHATTER = /^(ok|okay|thanks|thank you|好的|谢谢|收到|嗯|行)[.!。！]*$/i;

const PROJECT_SIGNALS = [
  /(?:^|[\s`'"(])(?:\.{0,2}\/)?[\w@.-]+\/[\w@./-]+/, // a path like src/core/x.js
  /(?:^|[\s`'"(])[\w@.-]+\/(?=$|[\s`'"),.;:])/, // a directory like tests/
  /\b[\w-]+\.(?:js|mjs|cjs|ts|tsx|jsx|py|go|rs|java|kt|rb|php|cs|c|cc|cpp|h|hpp|vue|svelte|json|ya?ml|toml|sql|sh|md|css|scss|html)\b/i,
  /\b(?:repo|repository|codebase|monorepo|module|package\.json|tsconfig|schema|migration|endpoint|api route|build script|ci pipeline|test suite|branch|commit|lint rule|architecture|directory|folder)\b/i,
  /(?:仓库|代码库|项目里|本项目|这个项目|模块|架构|目录|分支|接口|表结构|迁移|构建|流水线|测试用例|配置文件)/,
  /`[^`]+\(\)`|`[A-Za-z_][\w.]*`/ // inline code identifiers
];

const USER_SIGNALS = [
  /\bthe user\b.*\b(?:prefers?|likes?|wants?|usually|always|never|hates?|uses?)\b|\bpersonally\b|\bin (?:their|my) own (?:code|projects?)\b/i,
  /\b(?:i|i'm|i am|my|me)\b.*\b(?:prefer|like|want|usually|always|never|hate|use)\b/i,
  /\b(?:call me|my name|reply in|respond in|answer in|timezone|in general|across projects|everywhere)\b/i,
  /(?:我喜欢|我习惯|我偏好|我希望|我一般|我通常|我不喜欢|叫我|用中文|用英文|回复风格|所有项目|任何项目|通用)/
];

const REPO_REF = /\b(?:this|the current|current|our|that|the) (?:repo|repository|project|codebase|workspace|monorepo)(?:'s)?\b|\b(?:in|inside|within|outside|for) (?:the )?repo(?:sitory)?\b|\brepo conventions?\b|\bhere\b|(?:这个|本|当前|此|该)(?:仓库|项目|代码库)|这里/i;
const CLAUSE_JOINER = /,\s*(?=(?:while|but|whereas|except|unless|though|although|and|so|which|where)\b)|，/i;

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function repoRefTest(projectNames = []) {
  const names = projectNames.map((name) => String(name || '').trim()).filter((name) => name.length >= 3);
  const named = names.length ? new RegExp(`(?:^|[^\\w-])(?:${names.map(escapeRegExp).join('|')})(?:$|[^\\w-])`, 'i') : null;
  return (text) => REPO_REF.test(text) || Boolean(named?.test(text));
}

/**
 * User scope means "true in every project". A personal statement that carries
 * a clause about the current repo ("... (outside this repo's 2-space
 * convention)") read as local advice in another repo and flipped the answer
 * there (DeepSeek e2e scenario 3). Drop such clauses; if nothing personal is
 * left, the statement is about the repo and does not belong in user scope.
 * @returns {{ content: string, changed: boolean, repoBound: boolean }}
 */
export function normalizeUserScopeContent(content, { projectNames = [] } = {}) {
  const text = normalizeMemoryText(content);
  const hasRef = repoRefTest(projectNames);
  if (!hasRef(text)) return { content: text, changed: false, repoBound: false };
  const withoutParens = text.replace(/\s*[(（][^()（）]*[)）]/g, (group) => (hasRef(group) ? '' : group));
  const sentences = withoutParens.split(/(?<=[.!?。！？;；])\s*/).map((sentence) => {
    const end = /[.!?。！？;；]$/.test(sentence) ? sentence.slice(-1) : '';
    const body = end ? sentence.slice(0, -1) : sentence;
    const kept = body.split(CLAUSE_JOINER).map((part) => part.trim()).filter((part) => part && !hasRef(part));
    return kept.length ? `${kept.join(', ')}${end}` : '';
  }).filter(Boolean);
  let kept = sentences.join(' ').replace(/[;；,，]\s*$/, '').replace(/\s+([.,;。])/g, '$1').trim();
  if (kept && /[;；]$/.test(kept)) kept = `${kept.slice(0, -1)}.`;
  if (kept && /[.!?]$/.test(text) && !/[.!?。！？]$/.test(kept)) kept = `${kept}.`;
  if (kept.replace(/[\s.,;!?。，；！？]/g, '').length < 6 || hasRef(kept)) return { content: text, changed: false, repoBound: true };
  return { content: kept, changed: kept !== text, repoBound: false };
}

/**
 * Final placement of a candidate the classifier (or the caller) put in user
 * scope or left ambiguous: normalized personal text, or project + pending.
 */
export function placeUserScoped({ content, classified, projectNames = [], summary = '', category = '', scopeHint = '' }) {
  if (classified.scope === 'user' && !classified.pending) {
    const normalized = normalizeUserScopeContent(content, { projectNames });
    if (normalized.repoBound) return { scope: 'project', pending: true, reason: 'repo_bound_user', content };
    return { ...classified, content: normalized.content, normalized: normalized.changed };
  }
  if (classified.pending) {
    // Mixed signals often come from one repo clause in a personal statement.
    const normalized = normalizeUserScopeContent(content, { projectNames });
    if (normalized.changed) {
      const again = classifyScope({ content: normalized.content, summary: '', category, scopeHint });
      if (again.scope === 'user' && !again.pending) return { ...again, content: normalized.content, normalized: true, reason: 'normalized_user' };
    }
  }
  return { ...classified, content };
}

function countSignals(text, patterns) {
  return patterns.reduce((sum, pattern) => sum + (pattern.test(text) ? 1 : 0), 0);
}

/**
 * @param {{ content: string, summary?: string, category?: string, scopeHint?: 'user'|'project' }} candidate
 * @returns {{ scope: 'user'|'project', pending: boolean, reason: string }}
 */
export function classifyScope(candidate = {}) {
  const text = `${candidate.summary || ''} ${candidate.content || ''}`;
  const project = countSignals(text, PROJECT_SIGNALS);
  const user = countSignals(text, USER_SIGNALS);
  const hint = candidate.scopeHint === 'project' || candidate.scopeHint === 'user' ? candidate.scopeHint : '';
  if (project > 0 && user > 0) return { scope: 'project', pending: true, reason: 'mixed_signals' };
  const rule = project > 0 ? 'project' : 'user';
  // An extractor hint that contradicts the rule is a coin flip: ask.
  if (hint && hint !== rule && (project > 0 || user > 0)) return { scope: 'project', pending: true, reason: 'hint_conflict' };
  if (project > 0) return { scope: 'project', pending: false, reason: 'project_signals' };
  if (user > 0) return { scope: 'user', pending: false, reason: 'user_signals' };
  if (hint === 'project') return { scope: 'project', pending: true, reason: 'hint_only' };
  return { scope: 'user', pending: false, reason: 'default_user' };
}

/**
 * @param {object[]} candidates  extractor output (no scope needed)
 * @param {{ scopes: { user?: {type,id}, project?: {type,id} }, minChars?: number, maxChars?: number }} context
 * @returns {{ admitted: object[], rejected: { candidate: object, reason: string }[] }}
 */
export function admitCandidates(candidates = [], { scopes = {}, projectNames = [], minChars = 6, maxChars = 2000 } = {}) {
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
    if (META.test(content)) { reject('meta'); continue; }
    const placed = placeUserScoped({ content, classified: classifyScope({ content, summary, category, scopeHint: candidate?.scopeHint }),
      projectNames, category, scopeHint: candidate?.scopeHint });
    const classified = placed;
    const finalContent = placed.content;
    const scope = scopes[classified.scope];
    if (!scope) { reject(`no_${classified.scope}_scope`); continue; }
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
    // Experience is a lesson from something observed; a user remark alone waits for review.
    const observed = category !== 'experience' || evidence.some((item) => item.kind === 'tool_result');
    const explicitUserFact = observed && epistemic === 'fact' && evidence.some((item) => item.kind === 'user_message');
    admitted.push({
      category,
      scope: { type: scope.type, id: String(scope.id) },
      scopePending: classified.pending,
      scopeReason: classified.reason,
      content: finalContent,
      summary: scope.type === 'user' && summary
        ? (normalizeUserScopeContent(summary, { projectNames }).repoBound ? '' : normalizeUserScopeContent(summary, { projectNames }).content)
        : summary,
      epistemic,
      confidence,
      evidence,
      semanticKey: normalizeMemoryText(candidate?.semanticKey).toLowerCase().slice(0, 120),
      // Explicit user statements land active; everything else (and anything
      // with an unsettled scope) waits as a candidate.
      status: explicitUserFact && !classified.pending ? 'active' : 'candidate',
      // Link to an existing memory the extractor saw; the worker re-checks it at commit.
      sameAs: candidate?.sameAs ? String(candidate.sameAs) : '',
      updates: candidate?.updates ? String(candidate.updates) : '',
      source: { kind: 'extraction', ref: evidence[0].ref }
    });
  }
  return { admitted, rejected };
}

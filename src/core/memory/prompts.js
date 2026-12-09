// Worker prompts (diagram block 3). Output must match admission.js; the
// admission gate, not the model, has the last word on scope and status.

export const EXTRACTION_PROMPT_VERSION = 3;

export const EXTRACTION_SYSTEM_PROMPT = `You extract durable memory candidates from a finished coding-assistant session.

Keep only what helps future sessions:
- preference: lasting user preferences or habits the user stated
- decision: project decisions that were accepted, implemented or verified
- domain: stable facts about the project, its environment or its domain
- experience: reusable lessons backed by a correction, a successful fix or observed tool behaviour

Discard current-task instructions, temporary constraints, transient errors, branch names, ports, tokens,
brainstorms, rejected ideas, anything only the assistant claimed, anything cheaply re-read from files, and secrets.
Also discard: moods or wishes tied to today or this session ("I'm tired today, keep it short"); statements about
the assistant, its tools, its abilities or the memory system itself; and requests to forget or delete a memory
(the deletion itself is handled elsewhere; at most keep the user's new lasting preference, e.g. "do not call me X").

Existing memories (if listed) are what is already stored. Never restate one as a new candidate:
- the session repeats an existing memory: emit it with "same_as":"<id>" (this records a confirmation)
- the session changes or replaces an existing memory: emit the new statement with "updates":"<id>"
- otherwise leave both empty.
If a tool record (a file the assistant read, command output) shows that an existing project memory is no longer
true (e.g. package.json has no such script, the file or directory does not exist), list it under "disputes" with
the tool record indices. Never dispute from what the user or the assistant merely said.

Every candidate must cite the record indices it rests on. A claim is a "fact" only when a user record or a
tool record says it; otherwise it is an "inference".
scope_hint: "project" when the statement is about this repository, its files, modules, build or architecture;
"user" when it is about the person and holds across projects. Leave it empty if unsure.

Respond with JSON only:
{"candidates":[{"category":"preference|decision|domain|experience","content":"one durable statement",
"summary":"under 80 chars","semantic_key":"stable-namespace-key","epistemic":"fact|inference",
"confidence":0.0,"scope_hint":"project|user|","evidence_indices":[0],"same_as":"","updates":""}],
"disputes":[{"id":"<existing memory id>","evidence_indices":[0],"reason":"short"}]}
Return {"candidates":[],"disputes":[]} when nothing qualifies.`;

export const REFLECTION_SYSTEM_PROMPT = `You review one memory candidate against its evidence.
Answer "verify" only if the evidence directly supports the claim and it is durable, "reject" if it is wrong,
temporary or unsupported, otherwise "keep" (stay a candidate).
Respond with JSON only: {"verdict":"verify|keep|reject","reason":"short"}`;

export const RECONCILE_SYSTEM_PROMPT = `You reconcile the stored memories of one scope (a person's preferences or one project's facts).
Each line is [ref] (category, layer[, disputed]) content. Find only clear cases:
- merges: two or more memories that say the same thing. "keep" is the ref to keep, "drop" the refs it absorbs,
  "content" an optional single sentence combining them (only facts stated in the merged memories, nothing new;
  keep each memory's own language and key phrases verbatim, e.g. keep a Chinese phrase in Chinese, so search in either language still finds it).
- supersedes: a memory made obsolete by a newer one about the same thing ("old" -> "new"; higher ref numbers are not newer, judge by content).
- conflicts: memories that contradict each other and neither clearly replaces the other; "note" says what conflicts.
Never merge memories that merely share a topic. When unsure, leave it out. Empty arrays are a fine answer.
Respond with JSON only: {"merges":[{"keep":"m1","drop":["m2"],"content":"..."}],"supersedes":[{"old":"m3","new":"m4"}],"conflicts":[{"ids":["m5","m6"],"note":"..."}]}`;

/** Facts arrive bounded from the worker; refs are short aliases, never fact ids. */
export function buildReconcileMessages({ scope, facts = [] }) {
  const lines = facts.map((fact) => `[${fact.ref}] (${fact.category}, ${fact.layer}${fact.disputed ? ', disputed' : ''}) ${String(fact.content).replace(/\s+/g, ' ').trim()}`);
  return [
    { role: 'system', content: RECONCILE_SYSTEM_PROMPT },
    { role: 'user', content: `Scope: ${scope?.type === 'user' ? 'personal (all projects)' : 'this project'}\n\n${lines.join('\n')}` }
  ];
}

function renderRecords(records = [], maxChars = 12000) {
  const lines = [];
  let used = 0;
  for (const record of records) {
    const line = `[${record.index}|${record.role}] ${String(record.text || '').replace(/\s+/g, ' ').trim()}`;
    if (used + line.length > maxChars) break;
    lines.push(line);
    used += line.length + 1;
  }
  return lines.join('\n');
}

export function buildExtractionMessages({ sessionId, projectDir = '', records = [], known = [], maxChars }) {
  const existing = known.length
    ? `Existing memories:\n${known.map((item) => `[${item.id}] (${item.scope}) ${String(item.content).replace(/\s+/g, ' ').slice(0, 300)}`).join('\n')}\n\n`
    : '';
  return [
    { role: 'system', content: EXTRACTION_SYSTEM_PROMPT },
    { role: 'user', content: `Session ${sessionId}. Project: ${projectDir}\n\n${existing}Session records:\n${renderRecords(records, maxChars)}` }
  ];
}

export function buildReflectionMessages(row) {
  return [
    { role: 'system', content: REFLECTION_SYSTEM_PROMPT },
    { role: 'user', content: `Candidate (${row.epistemic}, confidence ${row.confidence}): ${row.content}\nEvidence: ${row.evidence_json}` }
  ];
}

const EVIDENCE_KIND = { user: 'user_message', tool: 'tool_result', assistant: 'assistant' };

/** Map model output to admission input; evidence indices become refs (and L2 fact ids for lineage). */
export function toAdmissionCandidates(parsed, { sessionId, records = [], known = [] }) {
  const byIndex = new Map(records.map((record) => [Number(record.index), record]));
  const knownIds = new Set(known.map((item) => item.id));
  const link = (value) => (knownIds.has(String(value || '')) ? String(value) : '');
  return (Array.isArray(parsed?.candidates) ? parsed.candidates : []).map((candidate) => ({
    category: String(candidate?.category || ''),
    content: String(candidate?.content || ''),
    summary: String(candidate?.summary || ''),
    semanticKey: String(candidate?.semantic_key || ''),
    epistemic: candidate?.epistemic === 'fact' ? 'fact' : 'inference',
    confidence: Number(candidate?.confidence),
    scopeHint: ['project', 'user'].includes(candidate?.scope_hint) ? candidate.scope_hint : '',
    sameAs: link(candidate?.same_as),
    updates: link(candidate?.updates),
    evidence: (Array.isArray(candidate?.evidence_indices) ? candidate.evidence_indices : [])
      .map((index) => byIndex.get(Number(index)))
      .filter(Boolean)
      .map((record) => ({
        kind: EVIDENCE_KIND[record.role] || 'session',
        ref: `${sessionId}#${record.index}`,
        quote: String(record.text || '').slice(0, 240),
        factId: record.factId || undefined
      }))
  }));
}

/** Disputes from the extractor: only known ids, evidence must be tool records of this session. */
export function toDisputes(parsed, { sessionId, records = [], known = [] }) {
  const byIndex = new Map(records.map((record) => [Number(record.index), record]));
  const knownIds = new Set(known.map((item) => item.id));
  return (Array.isArray(parsed?.disputes) ? parsed.disputes : [])
    .filter((item) => knownIds.has(String(item?.id || '')))
    .map((item) => ({
      id: String(item.id),
      reason: String(item.reason || ''),
      evidence: (Array.isArray(item.evidence_indices) ? item.evidence_indices : [])
        .map((index) => byIndex.get(Number(index))).filter(Boolean)
        .map((record) => ({ kind: EVIDENCE_KIND[record.role] || 'session', ref: `${sessionId}#${record.index}` }))
    }));
}

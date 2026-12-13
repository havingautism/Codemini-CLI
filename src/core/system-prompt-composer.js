import { buildMemorySnapshot } from './memory-prompt.js';
import { loadProjectInstructions } from './project-instructions.js';
import { buildReplyLanguageDirective, stripReplyLanguageDirective } from './reply-language.js';
import { loadSoulPrompt, buildSoulGuard, isDefaultSoul } from './soul.js';

function normalizePromptPart(value) {
  return stripReplyLanguageDirective(String(value || '').trim());
}

function joinPromptParts(parts) {
  return parts.map(normalizePromptPart).filter(Boolean).join('\n\n');
}

const MEMORY_TAIL_RE = /(^|\n\n)<(?:core_memory|relevant_memory)>/g;

/**
 * Insert a block (the execution-mode block) right before the volatile memory
 * tail, or append it when there is no memory. Everything above stays
 * byte-identical, so the cached prefix survives.
 */
export function insertBeforeVolatileTail(systemPrompt, block) {
  const text = String(systemPrompt || '').trim();
  const extra = String(block || '').trim();
  if (!extra) return text;
  let index = -1;
  for (const match of text.matchAll(MEMORY_TAIL_RE)) index = match.index + match[1].length;
  if (index < 0) return [text, extra].filter(Boolean).join('\n\n');
  return [text.slice(0, index).trimEnd(), extra, text.slice(index)].filter(Boolean).join('\n\n');
}

async function resolveSoulBlock(config, soulContext) {
  const loaded = await loadSoulPrompt(config, { context: soulContext });
  // The Default soul only restates the base tone; skip it and its guard.
  if (!loaded?.prompt || isDefaultSoul(loaded)) return '';
  return [loaded.prompt, buildSoulGuard(loaded.category)].join('\n\n');
}

// Order (stable first, volatile last): base prompt (core -> platform ->
// sandbox -> environment) -> reply language -> non-default soul ->
// project instructions -> skills -> project context -> extras -> [mode block, inserted
// by the runtime] -> memory.
export async function composeSystemPrompt({
  shellRulesPrompt = '',
  config = {},
  workspaceRoot = process.cwd(),
  skillsPrompt = '',
  memorySnapshot,
  includeMemory = true,
  projectInstructionsSnippet,
  includeProjectInstructions = true,
  projectContextSnippet = '',
  projectContextGuidance = '',
  extraPrompts = [],
  includeSoul = true,
  soulContext,
} = {}) {
  const [soulBlock, memoryPrompt, projectInstructionsPrompt, resolvedSkillsPrompt] = await Promise.all([
    includeSoul ? resolveSoulBlock(config, soulContext).catch(() => '') : '',
    memorySnapshot !== undefined
      ? memorySnapshot
      : includeMemory
        ? buildMemorySnapshot({ config, workspaceRoot }).catch(() => '')
        : '',
    projectInstructionsSnippet !== undefined
      ? projectInstructionsSnippet
      : includeProjectInstructions
        ? loadProjectInstructions({ cwd: workspaceRoot, config }).catch(() => '')
        : '',
    Promise.resolve(skillsPrompt),
  ]);
  // Supplied parts lose any stray reply-language directive; the composer owns
  // the single copy, placed in the stable prefix right after the base prompt.
  const body = [
    normalizePromptPart(shellRulesPrompt),
    buildReplyLanguageDirective(config),
    joinPromptParts([
      soulBlock,
      projectInstructionsPrompt,
      resolvedSkillsPrompt,
      projectContextSnippet,
      projectContextSnippet ? projectContextGuidance : '',
      ...extraPrompts
    ]),
  ].filter(Boolean).join('\n\n');
  if (!memoryPrompt) return body;
  return [body, String(memoryPrompt).trim()].filter(Boolean).join('\n\n');
}

import fs from 'node:fs/promises';
import path from 'node:path';
import { getBaseConfigDir } from './paths.js';

const DEFAULT_MAX_CHARS = 12000;
const CANDIDATE_FILES = [
  'AGENTS.md',
  path.join('.agents', 'AGENTS.md'),
  path.join('.agents', 'agents.md'),
  path.join('.codemini', 'AGENTS.md'),
  'CLAUDE.md'
];

function trimProjectInstructions(value, maxChars = DEFAULT_MAX_CHARS) {
  const text = String(value || '').trim();
  if (!text) return '';
  const limit = Math.max(1000, Number(maxChars) || DEFAULT_MAX_CHARS);
  if (text.length <= limit) return text;
  return `${text.slice(0, limit - 120).trimEnd()}\n\n[Project instructions truncated: keep AGENTS.md concise or move details into linked docs.]`;
}

async function readFirstExistingFile(cwd, candidates = CANDIDATE_FILES) {
  let current = path.resolve(cwd);
  while (true) {
    for (const candidate of candidates) {
      const absolutePath = path.resolve(current, candidate);
      let stat;
      try {
        stat = await fs.stat(absolutePath);
      } catch {
        continue;
      }
      if (!stat?.isFile()) continue;
      const content = await fs.readFile(absolutePath, 'utf8');
      const relativePath = path.relative(cwd, absolutePath) || candidate;
      return {
        path: absolutePath,
        relativePath: relativePath.split(path.sep).join('/'),
        content
      };
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

export function getGlobalInstructionsPath() {
  return path.join(getBaseConfigDir(), 'AGENTS.md');
}

async function readGlobalInstructions(maxChars) {
  const filePath = getGlobalInstructionsPath();
  let content = '';
  try {
    content = await fs.readFile(filePath, 'utf8');
  } catch {
    return '';
  }
  const body = trimProjectInstructions(content, maxChars);
  if (!body) return '';
  return ['<user_instructions>', `Source: ${filePath}`, body, '</user_instructions>'].join('\n');
}

export async function loadProjectInstructions({
  cwd = process.cwd(),
  config = {},
  maxChars = config?.context?.project_instructions_max_chars
} = {}) {
  const enabled = config?.context?.project_instructions_enabled !== false;
  if (!enabled) return '';

  // User-level instructions apply to every project (opencode: ~/.config/opencode/AGENTS.md).
  const found = await readFirstExistingFile(cwd);
  // Skip the user file when it is the project file (workspace == global dir).
  const globalBlock = found && path.resolve(found.path) === path.resolve(getGlobalInstructionsPath())
    ? ''
    : await readGlobalInstructions(maxChars);
  const body = found ? trimProjectInstructions(found.content, maxChars) : '';
  const projectBlock = body
    ? [
        '<project_instructions>',
        `Source: ${found.relativePath}`,
        body,
        '</project_instructions>'
      ].join('\n')
    : '';
  return [globalBlock, projectBlock].filter(Boolean).join('\n\n');
}

function isInside(parent, child) {
  const relative = path.relative(parent, child);
  return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
}

async function firstInstructionFileInDir(dir) {
  for (const candidate of CANDIDATE_FILES) {
    const absolutePath = path.join(dir, candidate);
    try {
      const stat = await fs.stat(absolutePath);
      if (stat.isFile()) return absolutePath;
    } catch {}
  }
  return '';
}

/**
 * Instruction files in subdirectories between a read file and the workspace
 * root (exclusive). They ride along with the read result, not the system
 * prompt, so the cached prefix never changes (opencode instruction.resolve).
 * `seen` holds absolute paths already attached in this session.
 */
export async function collectNestedInstructions({
  workspaceRoot,
  filePath,
  seen = new Set(),
  config = {},
  maxChars = config?.context?.project_instructions_max_chars
} = {}) {
  if (config?.context?.project_instructions_enabled === false) return '';
  const root = path.resolve(String(workspaceRoot || ''));
  const target = path.resolve(root, String(filePath || ''));
  if (!isInside(root, target)) return '';
  const blocks = [];
  let current = path.dirname(target);
  while (isInside(root, current)) {
    const found = await firstInstructionFileInDir(current);
    if (found && found !== target && !seen.has(found)) {
      seen.add(found);
      let content = '';
      try {
        content = await fs.readFile(found, 'utf8');
      } catch {}
      const body = trimProjectInstructions(content, maxChars);
      if (body) {
        const relativePath = path.relative(root, found).split(path.sep).join('/');
        blocks.push(['<nested_instructions>', `Source: ${relativePath}`, body, '</nested_instructions>'].join('\n'));
      }
    }
    current = path.dirname(current);
  }
  return blocks.join('\n\n');
}

export function buildDefaultAgentsMd() {
  return `# AGENTS.md

This file gives coding agents stable project instructions. Keep it short and use it as a map, not as full documentation.

## Project

- Describe what this repository is and the main runtime or product surface.
- Note required runtime versions and package managers.

## Commands

- Install: \`npm install\`
- Test: \`npm test\`
- Build: add the project build command here.

## Task Routing

- CLI or command behavior: list the entry files here.
- Runtime behavior: list the core runtime files here.
- Web UI behavior: list the server, state, and component roots here.
- Tests: list focused test files for common changes.

## Rules

- Use project/file indexes for orientation, then inspect real source files before editing.
- Keep generated output and build artifacts out of manual edits.
- Put reusable workflows in skills; put always-needed project facts and routing rules here.
`;
}

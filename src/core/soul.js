import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getBaseConfigDir } from './paths.js';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const BUNDLED_SOULS_DIR = path.resolve(MODULE_DIR, '..', '..', 'souls');
const SOUL_CATEGORIES = ['coding', 'daily'];

function getCustomSoulsDir() {
  return path.join(getBaseConfigDir(), 'souls');
}

export { BUNDLED_SOULS_DIR, getCustomSoulsDir, SOUL_CATEGORIES };

export function normalizeSoulCategory(value, fallback = 'coding') {
  const category = String(value || '').trim().toLowerCase();
  return SOUL_CATEGORIES.includes(category) ? category : fallback;
}

export function soulContextFromExecutionMode(mode = 'normal') {
  const normalized = String(mode || '').trim().toLowerCase();
  return ['plan', 'code', 'coding', 'spec', 'crew'].includes(normalized) ? 'coding' : 'daily';
}

function normalizeSoulName(value) {
  const name = String(value || '').trim();
  return name || 'Default';
}

function soulNameKey(value) {
  return String(value || '').trim().normalize('NFC').toLowerCase();
}

export function soulNameEquals(left, right) {
  return soulNameKey(left) === soulNameKey(right);
}

export const SOUL_NAME_MAX_LENGTH = 64;
const SOUL_NAME_MAX_BYTES = 200;
// Characters Windows, macOS, or Linux reject in file names, plus every path separator.
const SOUL_NAME_FORBIDDEN = /[<>:"/\\|?*\u0000-\u001f\u007f-\u009f]/u;
const WINDOWS_RESERVED_NAMES = new Set([
  'con', 'prn', 'aux', 'nul',
  ...Array.from({ length: 9 }, (_, i) => `com${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `lpt${i + 1}`),
  'com¹', 'com²', 'com³', 'lpt¹', 'lpt²', 'lpt³',
]);

export class SoulError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'SoulError';
    this.code = code;
  }
}

/** Returns the reason a soul name cannot be a file name, or '' when it can. */
export function soulNameProblem(value) {
  const name = String(value ?? '');
  if (!name.trim()) return 'soul_name_empty';
  if (name === '.' || name === '..') return 'soul_name_dots';
  if (SOUL_NAME_FORBIDDEN.test(name)) return 'soul_name_invalid_chars';
  if (/^[\s.]|[\s.]$/u.test(name)) return 'soul_name_edge';
  if (WINDOWS_RESERVED_NAMES.has(name.split('.')[0].trim().toLowerCase())) return 'soul_name_reserved';
  if ([...name].length > SOUL_NAME_MAX_LENGTH || new TextEncoder().encode(name).length > SOUL_NAME_MAX_BYTES) {
    return 'soul_name_too_long';
  }
  return '';
}

const SOUL_NAME_MESSAGES = {
  soul_name_empty: 'Soul name is required',
  soul_name_dots: 'Soul name cannot be "." or ".."',
  soul_name_invalid_chars: 'Soul name cannot contain < > : " / \\ | ? * or control characters',
  soul_name_edge: 'Soul name cannot start or end with a space or a dot',
  soul_name_reserved: 'Soul name is reserved by Windows (CON, PRN, AUX, NUL, COM1-9, LPT1-9)',
  soul_name_too_long: `Soul name must be at most ${SOUL_NAME_MAX_LENGTH} characters`,
};

export function assertValidSoulName(value) {
  const problem = soulNameProblem(value);
  if (problem) throw new SoulError(problem, SOUL_NAME_MESSAGES[problem]);
  return String(value).normalize('NFC');
}

function isSafeSoulLookupName(value) {
  // Lookups only refuse path syntax, so souls created under older, looser rules still resolve.
  const name = String(value || '').trim();
  return Boolean(name) && name !== '.' && name !== '..' && !SOUL_NAME_FORBIDDEN.test(name);
}

function resolveCustomSoulPath(customPath = '') {
  const raw = String(customPath || '').trim();
  if (!raw) return '';
  if (path.isAbsolute(raw)) return raw;
  return path.join(getBaseConfigDir(), raw);
}

async function resolveSoulFilePath(dir, name, category = '') {
  const requested = String(name || '').trim().normalize('NFC');
  if (!isSafeSoulLookupName(requested)) return '';

  const tryDir = async (targetDir) => {
    try {
      const entries = await fs.readdir(targetDir);
      const requestedFile = `${requested}.md`;
      // On a case-insensitive volume, accessing the requested spelling can
      // succeed even when the stored name has different casing.
      const expected = soulNameKey(requestedFile);
      const match = entries.includes(requestedFile)
        ? requestedFile
        : entries.find((file) => soulNameKey(file) === expected);
      return match ? path.join(targetDir, match) : '';
    } catch {
      return '';
    }
  };

  const preferred = normalizeSoulCategory(category, '');
  const searchOrder = preferred
    ? [preferred, ...SOUL_CATEGORIES.filter((item) => item !== preferred), '']
    : [...SOUL_CATEGORIES, ''];

  for (const item of searchOrder) {
    const targetDir = item ? path.join(dir, item) : dir;
    const found = await tryDir(targetDir);
    if (found) return found;
  }
  return '';
}

async function readSoulPreset(dir, preset, category = '') {
  const filePath = await resolveSoulFilePath(dir, preset, category);
  if (!filePath) return { content: '', category: '', filePath: '' };
  const content = await fs.readFile(filePath, 'utf8');
  const relative = path.relative(dir, filePath);
  const parts = relative.split(/[/\\]/);
  const resolvedCategory = SOUL_CATEGORIES.includes(parts[0]) ? parts[0] : 'coding';
  return {
    content: String(content || '').trim(),
    category: resolvedCategory,
    filePath,
  };
}

async function listSoulEntriesInRoot(rootDir, scope) {
  const souls = [];
  const pushFile = async (filePath, category) => {
    const base = path.basename(filePath);
    if (!base.toLowerCase().endsWith('.md')) return;
    const name = base.slice(0, -3);
    const content = await fs.readFile(filePath, 'utf8');
    souls.push({
      name,
      category: normalizeSoulCategory(category, 'coding'),
      scope,
      preview: String(content || '').split('\n').slice(0, 3).join('\n').slice(0, 120),
      content: String(content || ''),
    });
  };

  try {
    const entries = await fs.readdir(rootDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory() && SOUL_CATEGORIES.includes(entry.name)) {
        const categoryDir = path.join(rootDir, entry.name);
        const files = await fs.readdir(categoryDir);
        for (const file of files) {
          await pushFile(path.join(categoryDir, file), entry.name);
        }
        continue;
      }
      if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        // Legacy flat custom souls → treat as daily (entertainment) by default.
        await pushFile(path.join(rootDir, entry.name), scope === 'custom' ? 'daily' : 'coding');
      }
    }
  } catch {}
  return souls;
}

export function getActiveSoulName(config = {}, category = 'coding') {
  const soul = config?.soul || {};
  const key = normalizeSoulCategory(category, 'coding');
  const fromCategory = String(soul?.[key] || '').trim();
  if (fromCategory) return normalizeSoulName(fromCategory);
  const legacy = String(soul?.preset || '').trim();
  if (legacy) return normalizeSoulName(legacy);
  return 'Default';
}

export async function listSouls(config = {}) {
  const activeByCategory = {
    coding: getActiveSoulName(config, 'coding'),
    daily: getActiveSoulName(config, 'daily'),
  };
  const bundled = await listSoulEntriesInRoot(BUNDLED_SOULS_DIR, 'builtin');
  const custom = await listSoulEntriesInRoot(getCustomSoulsDir(), 'custom');
  const seen = new Set();
  const souls = [];
  for (const soul of [...custom, ...bundled]) {
    const key = `${soul.scope}:${soul.category}:${soul.name}`.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    souls.push({
      name: soul.name,
      category: soul.category,
      scope: soul.scope,
      preview: soul.preview,
      active: soulNameEquals(soul.name, activeByCategory[soul.category]),
    });
  }
  souls.sort((a, b) => {
    if (a.category !== b.category) return a.category.localeCompare(b.category);
    if (a.scope !== b.scope) return a.scope === 'builtin' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  return souls;
}

export async function readSoulContent(name, { preferCategory = '' } = {}) {
  const requested = String(name || '').trim();
  if (!requested) throw new Error('Missing soul name');
  const customPath = await resolveSoulFilePath(getCustomSoulsDir(), requested, preferCategory);
  if (customPath) {
    const content = await fs.readFile(customPath, 'utf8');
    const relative = path.relative(getCustomSoulsDir(), customPath);
    const parts = relative.split(/[/\\]/);
    const category = SOUL_CATEGORIES.includes(parts[0]) ? parts[0] : 'daily';
    return { name: path.basename(customPath, '.md'), content, scope: 'custom', category };
  }
  const bundledPath = await resolveSoulFilePath(BUNDLED_SOULS_DIR, requested, preferCategory);
  if (!bundledPath) throw new SoulError('soul_not_found', `Soul not found: ${requested}`);
  const content = await fs.readFile(bundledPath, 'utf8');
  const relative = path.relative(BUNDLED_SOULS_DIR, bundledPath);
  const parts = relative.split(/[/\\]/);
  const category = SOUL_CATEGORIES.includes(parts[0]) ? parts[0] : 'coding';
  return { name: path.basename(bundledPath, '.md'), content, scope: 'builtin', category };
}

export async function createSoul({ name, content, category = 'daily' } = {}) {
  const safeName = assertValidSoulName(name);
  if (!String(content || '').trim()) throw new SoulError('soul_content_missing', 'Missing content');
  const resolvedCategory = normalizeSoulCategory(category, 'daily');
  const bundledCheck = await resolveSoulFilePath(BUNDLED_SOULS_DIR, safeName);
  if (bundledCheck) throw new SoulError('soul_builtin_conflict', 'Name conflicts with builtin soul');
  const customDir = path.join(getCustomSoulsDir(), resolvedCategory);
  await fs.mkdir(customDir, { recursive: true });
  const existing = await resolveSoulFilePath(getCustomSoulsDir(), safeName);
  if (existing) throw new SoulError('soul_exists', 'Soul already exists');
  // `wx` keeps a concurrent create with the same name from overwriting the first file.
  await fs.writeFile(path.join(customDir, `${safeName}.md`), content, { encoding: 'utf8', flag: 'wx' }).catch((error) => {
    if (error?.code === 'EEXIST') throw new SoulError('soul_exists', 'Soul already exists');
    throw error;
  });
  return { ok: true, name: safeName, category: resolvedCategory };
}

export async function updateSoulContent(name, content) {
  if (!String(content || '').trim()) throw new SoulError('soul_content_missing', 'Missing content');
  const customPath = await resolveSoulFilePath(getCustomSoulsDir(), name);
  if (!customPath) throw new SoulError('soul_not_found', 'Custom soul not found');
  await fs.writeFile(customPath, content, 'utf8');
  return { ok: true };
}

export async function deleteSoul(name) {
  const bundledPath = await resolveSoulFilePath(BUNDLED_SOULS_DIR, name);
  if (bundledPath) throw new SoulError('soul_builtin_readonly', 'Cannot delete builtin soul');
  const customPath = await resolveSoulFilePath(getCustomSoulsDir(), name);
  if (!customPath) throw new SoulError('soul_not_found', 'Custom soul not found');
  await fs.unlink(customPath);
  return { ok: true };
}

export async function loadSoulPrompt(config = {}, { context } = {}) {
  const customPath = resolveCustomSoulPath(config?.soul?.custom_path);
  if (customPath) {
    try {
      const content = await fs.readFile(customPath, 'utf8');
      const text = String(content || '').trim();
      if (text) {
        return {
          prompt: `[Soul custom]\n${text}`,
          category: normalizeSoulCategory(context, 'coding'),
          name: 'custom',
        };
      }
    } catch {
      // fall through to preset
    }
  }

  const category = normalizeSoulCategory(
    context || soulContextFromExecutionMode(config?.execution?.mode),
    'coding',
  );
  const preset = getActiveSoulName(config, category);

  for (const dir of [getCustomSoulsDir(), BUNDLED_SOULS_DIR]) {
    try {
      const result = await readSoulPreset(dir, preset, category);
      if (result.content) {
        return {
          prompt: `[Soul preset: ${preset} · ${result.category}]\n${result.content}`,
          category: result.category,
          name: preset,
          builtin: dir === BUNDLED_SOULS_DIR,
        };
      }
    } catch {}
  }

  const fallbackName = 'Default';
  const fallback = await readSoulPreset(BUNDLED_SOULS_DIR, fallbackName, category);
  return {
    prompt: `[Soul preset: ${fallbackName} · ${fallback.category || category}]\n${String(fallback.content || '').trim()}`,
    category: fallback.category || category,
    name: fallbackName,
    builtin: true,
  };
}

export function buildSoulGuard(category = 'coding') {
  if (category === 'daily') {
    return [
      '[Soul guard]',
      'Apply this soul to response tone and personality only.',
      'Keep technical decisions, code, paths, and command output accurate; never sacrifice correctness, security, or data safety for personality.',
      'Explicit user requirements override soul defaults.',
    ].join('\n');
  }
  return [
    '[Soul guard]',
    'Apply this coding soul to tone AND coding approach (how you plan, write, and refactor).',
    'Never sacrifice correctness, security, data safety, or explicit user requirements.',
    'Technical terms, code, file paths, and command output must remain precise and unchanged.',
  ].join('\n');
}

/** True for the bundled Default soul, which only restates the base tone. */
export function isDefaultSoul(loaded = {}) {
  return loaded?.builtin === true && loaded?.name === 'Default';
}

export async function buildSystemPromptWithSoul(baseSystemPrompt, config = {}, options = {}) {
  const loaded = await loadSoulPrompt(config, options);
  const guard = buildSoulGuard(loaded.category);
  return [String(baseSystemPrompt || '').trim(), loaded.prompt, guard].filter(Boolean).join('\n\n').trim();
}

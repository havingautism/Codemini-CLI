import fs from 'node:fs/promises';
import path from 'node:path';

import { execa } from 'execa';
import pLimit from 'p-limit';
import { LRUCache } from 'lru-cache';
import { normalizeProjectDirKey } from '../shared/project-key.js';

async function runGit(cwd, args) {
  const gitArgs = process.platform === 'win32' ? ['-c', 'core.longpaths=true', ...args] : args;
  return execa('git', gitArgs, {
    cwd,
    reject: false,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
}

function parseGitNumstat(text) {
  let linesAdded = 0;
  let linesRemoved = 0;
  for (const line of String(text || '').split('\n')) {
    if (!line.trim()) continue;
    const [addedRaw, removedRaw] = line.split('\t');
    if (addedRaw !== '-') linesAdded += Number(addedRaw) || 0;
    if (removedRaw !== '-') linesRemoved += Number(removedRaw) || 0;
  }
  return { linesAdded, linesRemoved };
}

async function mapWithConcurrency(values, concurrency, mapper) {
  return pLimit(Math.max(1, concurrency)).map(Array.isArray(values) ? values : [], mapper);
}

async function getGitBranch(cwd) {
  const symbolic = await runGit(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  if (symbolic.exitCode === 0) return String(symbolic.stdout || '').trim() || null;
  const fallback = await runGit(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const branch = String(fallback.stdout || '').trim();
  return fallback.exitCode === 0 && branch !== 'HEAD' ? branch : null;
}

function worktreeBasename(rawPath) {
  const normalized = String(rawPath || '').replace(/\\/g, '/').replace(/\/+$/, '');
  return normalized.split('/').filter(Boolean).pop() || rawPath;
}

function sameWorktreePath(left, right) {
  const a = normalizeProjectDirKey(left);
  const b = normalizeProjectDirKey(right);
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** Resolve 8.3 short names, junctions and drive-letter case before comparing. */
async function canonicalWorktreePath(value) {
  const resolved = path.resolve(String(value || '').trim());
  try {
    return await fs.realpath(resolved);
  } catch {
    return resolved;
  }
}

async function findWorktreeByPath(worktrees, rawPath) {
  const list = Array.isArray(worktrees) ? worktrees : [];
  const target = await canonicalWorktreePath(rawPath);
  const direct = list.find((wt) => sameWorktreePath(wt.path, target));
  if (direct) return direct;
  for (const wt of list) {
    if (sameWorktreePath(await canonicalWorktreePath(wt.path), target)) return wt;
  }
  return null;
}

export function parseGitWorktreeList(text) {
  const raw = String(text || '');
  const nulDelimited = raw.includes('\0');
  const blocks = nulDelimited
    ? raw.split('\0\0').filter(Boolean)
    : raw.replace(/\r\n/g, '\n').split(/\n{2,}/).map((block) => block.trim()).filter(Boolean);
  const entries = [];
  for (let index = 0; index < blocks.length; index += 1) {
    const lines = blocks[index].split(nulDelimited ? '\0' : '\n');
    let worktreePath = '';
    let head = null;
    let branch = null;
    let detached = false;
    let bare = false;
    let locked = false;
    let prunable = false;
    for (const line of lines) {
      if (line.startsWith('worktree ')) {
        worktreePath = line.slice('worktree '.length);
      } else if (line.startsWith('HEAD ')) {
        const sha = line.slice('HEAD '.length).trim();
        head = sha ? sha.slice(0, 7) : null;
      } else if (line.startsWith('branch ')) {
        const ref = line.slice('branch '.length).trim();
        branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref || null;
      } else if (line === 'detached') {
        detached = true;
      } else if (line === 'bare') {
        bare = true;
      } else if (line === 'locked' || line.startsWith('locked ')) {
        locked = true;
      } else if (line === 'prunable' || line.startsWith('prunable ')) {
        prunable = true;
      }
    }
    if (!worktreePath || bare || prunable) continue;
    const key = normalizeProjectDirKey(worktreePath);
    entries.push({
      path: worktreePath,
      key,
      name: worktreeBasename(worktreePath),
      branch,
      head,
      detached,
      isPrimary: index === 0,
      isCrew: key.includes('/.codemini/crew/worktrees/'),
      locked,
    });
  }
  return entries;
}

async function getGitWorktrees(cwd) {
  const result = await runGit(cwd, ['worktree', 'list', '--porcelain', '-z']);
  if (result.exitCode !== 0) return [];
  return parseGitWorktreeList(result.stdout);
}

const WINDOWS_RESERVED_NAMES = new Set([
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
]);

export function sanitizeWorktreeFolderName(rawName) {
  const cleaned = String(rawName || '')
    .trim()
    .replace(/[\\/]+/g, '-')
    .replace(/[:*?"<>|\u0000-\u001f]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 80);
  if (!cleaned || cleaned === '.' || cleaned === '..') return '';
  if (WINDOWS_RESERVED_NAMES.has(cleaned.toLowerCase())) return `${cleaned}-wt`;
  return cleaned;
}

async function ensureGitExcludeEntry(gitCommonDir, entry) {
  if (!gitCommonDir || !entry) return;
  const infoDir = path.join(gitCommonDir, 'info');
  const excludePath = path.join(infoDir, 'exclude');
  try {
    await fs.mkdir(infoDir, { recursive: true });
    let current = '';
    try {
      current = await fs.readFile(excludePath, 'utf8');
    } catch {}
    const normalizedEntry = entry.trim();
    const lines = current.split(/\r?\n/).map((line) => line.trim());
    if (lines.includes(normalizedEntry)) return;
    const prefix = current && !current.endsWith('\n') ? '\n' : '';
    await fs.appendFile(excludePath, `${prefix}${normalizedEntry}\n`, 'utf8');
  } catch {
    // Non-fatal: worktree creation can still proceed if exclude file is read-only.
  }
}

function makeGitError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

export async function createGitWorktree(projectDir, { name = '', baseRef = '' } = {}) {
  const resolvedInput = path.resolve(String(projectDir || '').trim());
  if (!resolvedInput) throw makeGitError('Missing project directory', 400);

  const rawName = String(name || '').trim();
  if (!rawName) throw makeGitError('Worktree name is required', 400);
  if (rawName.length > 120) throw makeGitError('Worktree name is too long (max 120 characters)', 400);
  if (/\s/.test(rawName) || rawName.startsWith('-') || rawName.includes('..')) {
    throw makeGitError('Worktree name cannot contain spaces, "..", or start with "-"', 400);
  }

  const topCheck = await runGit(resolvedInput, ['rev-parse', '--show-toplevel']);
  if (topCheck.exitCode !== 0 || !String(topCheck.stdout || '').trim()) {
    throw makeGitError('Not a git repository', 400);
  }

  const refCheck = await runGit(resolvedInput, ['check-ref-format', '--branch', rawName]);
  if (refCheck.exitCode !== 0) {
    throw makeGitError(`Invalid branch / worktree name: ${rawName}`, 400);
  }

  const headCheck = await runGit(resolvedInput, ['rev-parse', '--verify', 'HEAD']);
  if (headCheck.exitCode !== 0) {
    throw makeGitError('Repository has no commits yet. Make an initial commit before creating a worktree.', 400);
  }

  const existingWorktrees = await getGitWorktrees(resolvedInput);
  const primaryRoot = path.resolve(
    existingWorktrees.find((wt) => wt.isPrimary)?.path
      || existingWorktrees[0]?.path
      || String(topCheck.stdout || '').trim(),
  );

  const folderName = sanitizeWorktreeFolderName(rawName);
  if (!folderName) {
    throw makeGitError(`Invalid worktree folder name derived from "${rawName}"`, 400);
  }

  const worktreesBaseDir = path.join(primaryRoot, '.codemini', 'worktrees');
  const worktreePath = path.resolve(worktreesBaseDir, folderName);
  if (!worktreePath.startsWith(`${path.resolve(worktreesBaseDir)}${path.sep}`)) {
    throw makeGitError('Invalid worktree target path', 400);
  }

  let pathExists = false;
  try {
    await fs.access(worktreePath);
    pathExists = true;
  } catch {}
  if (pathExists) {
    throw makeGitError(`Worktree directory already exists: ${folderName}`, 409);
  }

  const commonDirRes = await runGit(primaryRoot, ['rev-parse', '--git-common-dir']);
  if (commonDirRes.exitCode === 0 && String(commonDirRes.stdout || '').trim()) {
    const gitCommonDir = path.resolve(primaryRoot, String(commonDirRes.stdout || '').trim());
    await ensureGitExcludeEntry(gitCommonDir, '.codemini/worktrees/');
  }

  await fs.mkdir(worktreesBaseDir, { recursive: true });

  const branchExistsRes = await runGit(primaryRoot, [
    'show-ref',
    '--verify',
    '--quiet',
    `refs/heads/${rawName}`,
  ]);
  const branchExists = branchExistsRes.exitCode === 0;
  const trimmedBaseRef = String(baseRef || '').trim();
  let baseCommit = 'HEAD';
  if (!branchExists && trimmedBaseRef) {
    const baseCheck = await runGit(primaryRoot, ['rev-parse', '--verify', '--end-of-options', `${trimmedBaseRef}^{commit}`]);
    if (baseCheck.exitCode !== 0) {
      throw makeGitError(`Base branch or ref not found: ${trimmedBaseRef}`, 400);
    }
    baseCommit = baseCheck.stdout.trim();
  }
  const addArgs = branchExists
    ? ['worktree', 'add', worktreePath, rawName]
    : ['worktree', 'add', '-b', rawName, worktreePath, baseCommit];

  const added = await runGit(primaryRoot, addArgs);
  if (added.exitCode !== 0) {
    const detail = String(added.stderr || added.stdout || '').trim() || 'Failed to create git worktree';
    const isConflict = /already checked out|already exists|already used/i.test(detail);
    throw makeGitError(detail, isConflict ? 409 : 400);
  }

  const worktrees = await getGitWorktrees(primaryRoot);
  const createdKey = normalizeProjectDirKey(worktreePath);
  const created = worktrees.find((wt) => sameWorktreePath(wt.path, worktreePath)) || {
    path: worktreePath,
    key: createdKey,
    name: folderName,
    branch: rawName,
    head: null,
    detached: false,
    isPrimary: false,
    isCrew: false,
    locked: false,
  };

  return {
    ok: true,
    projectRoot: primaryRoot,
    branch: rawName,
    existedBranch: branchExists,
    worktree: created,
    worktrees,
  };
}

export async function listGitBranches(projectDir) {
  const resolvedInput = path.resolve(String(projectDir || '').trim());
  if (!resolvedInput) throw makeGitError('Missing project directory', 400);

  const topCheck = await runGit(resolvedInput, ['rev-parse', '--show-toplevel']);
  if (topCheck.exitCode !== 0 || !String(topCheck.stdout || '').trim()) {
    throw makeGitError('Not a git repository', 400);
  }

  const current = await getGitBranch(resolvedInput);
  const refRes = await runGit(resolvedInput, [
    'for-each-ref',
    '--format=%(refname:short)\t%(HEAD)',
    '--sort=-committerdate',
    'refs/heads',
  ]);
  const branches = [];
  if (refRes.exitCode === 0) {
    for (const line of String(refRes.stdout || '').split(/\r?\n/)) {
      if (!line.trim()) continue;
      const [name] = line.split('\t');
      const trimmed = String(name || '').trim();
      if (trimmed) branches.push(trimmed);
    }
  }
  if (current && !branches.includes(current)) {
    branches.unshift(current);
  } else if (current) {
    const idx = branches.indexOf(current);
    if (idx > 0) {
      branches.splice(idx, 1);
      branches.unshift(current);
    }
  }
  return { current: current || branches[0] || '', branches };
}

export async function removeGitWorktree(
  projectDir,
  { worktreePath = '', force = false, deleteBranch = false, beforeRemove } = {},
) {
  const resolvedInput = path.resolve(String(projectDir || '').trim());
  const rawTarget = String(worktreePath || '').trim();
  if (!resolvedInput) throw makeGitError('Missing project directory', 400);
  if (!rawTarget) throw makeGitError('Missing worktreePath', 400);

  const topCheck = await runGit(resolvedInput, ['rev-parse', '--show-toplevel']);
  if (topCheck.exitCode !== 0 || !String(topCheck.stdout || '').trim()) {
    throw makeGitError('Not a git repository', 400);
  }

  const existingWorktrees = await getGitWorktrees(resolvedInput);
  const primaryRoot = path.resolve(
    existingWorktrees.find((wt) => wt.isPrimary)?.path
      || existingWorktrees[0]?.path
      || String(topCheck.stdout || '').trim(),
  );
  const target = await findWorktreeByPath(existingWorktrees, rawTarget);
  if (!target) {
    throw makeGitError('Worktree not found in this repository', 404);
  }
  if (target.isPrimary) {
    throw makeGitError('Cannot remove the primary worktree', 400);
  }
  if (target.isCrew) {
    throw makeGitError('Crew worktrees cannot be removed here', 400);
  }
  if (target.locked) {
    throw makeGitError('Unlock the worktree before removing it.', 409);
  }

  if (!force) {
    const statusRes = await runGit(target.path, ['status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none']);
    if (statusRes.exitCode !== 0) {
      throw makeGitError(String(statusRes.stderr || '').trim() || 'Could not check worktree status.', 400);
    }
    if (String(statusRes.stdout || '').trim()) {
      const err = makeGitError(
        'Worktree has uncommitted changes. Confirm force removal to discard them.',
        409,
      );
      err.dirty = true;
      throw err;
    }
  }

  await beforeRemove?.(target.path);
  const removeArgs = force
    ? ['worktree', 'remove', '--force', target.path]
    : ['worktree', 'remove', target.path];
  const removed = await runGit(primaryRoot, removeArgs);
  if (removed.exitCode !== 0) {
    const detail = String(removed.stderr || removed.stdout || '').trim() || 'Failed to remove git worktree';
    const isDirty = /contains modified or untracked files|use --force/i.test(detail);
    const err = makeGitError(detail, isDirty ? 409 : 400);
    if (isDirty) err.dirty = true;
    throw err;
  }

  let branchDeleted = false;
  let branchDeleteError = '';
  const worktrees = await getGitWorktrees(primaryRoot);
  if (deleteBranch && target.branch) {
    const stillUsed = worktrees.some((wt) => wt.branch === target.branch);
    if (stillUsed) {
      branchDeleteError = 'The branch is checked out in another worktree.';
    } else {
      const delRes = await runGit(primaryRoot, ['branch', '-d', '--', target.branch]);
      if (delRes.exitCode === 0) {
        branchDeleted = true;
      } else {
        branchDeleteError = String(delRes.stderr || delRes.stdout || '').trim() || 'Git refused to delete the branch.';
      }
    }
  }

  return {
    ok: true,
    projectRoot: primaryRoot,
    removedPath: target.path,
    removedKey: target.key,
    branch: target.branch || null,
    branchDeleted,
    ...(branchDeleteError ? { branchDeleteError } : {}),
    worktrees,
  };
}

async function countUntrackedLineStats(cwd) {
  const result = await runGit(cwd, ['ls-files', '--others', '--exclude-standard', '-z']);
  const files = String(result.stdout || '').split('\0').filter(Boolean);
  const counts = await mapWithConcurrency(files, 8, async (relativePath) => {
    try {
      const content = await fs.readFile(path.join(cwd, relativePath), 'utf8');
      return content ? content.split('\n').length : 0;
    } catch {
      return 0;
    }
  });
  return { linesAdded: counts.reduce((sum, count) => sum + count, 0), linesRemoved: 0 };
}

async function readGitLineStats(cwd) {
  const [head, untracked] = await Promise.all([
    runGit(cwd, ['rev-parse', '--verify', 'HEAD']),
    countUntrackedLineStats(cwd),
  ]);
  if (head.exitCode === 0) {
    const diff = await runGit(cwd, ['diff', 'HEAD', '--numstat']);
    const stats = parseGitNumstat(diff.stdout);
    return {
      linesAdded: stats.linesAdded + untracked.linesAdded,
      linesRemoved: stats.linesRemoved + untracked.linesRemoved,
    };
  }
  const [cached, unstaged] = await Promise.all([
    runGit(cwd, ['diff', '--cached', '--numstat']),
    runGit(cwd, ['diff', '--numstat']),
  ]);
  const cachedStats = parseGitNumstat(cached.stdout);
  const unstagedStats = parseGitNumstat(unstaged.stdout);
  return {
    linesAdded: cachedStats.linesAdded + unstagedStats.linesAdded + untracked.linesAdded,
    linesRemoved: cachedStats.linesRemoved + unstagedStats.linesRemoved,
  };
}

async function readGitStatusEntries(cwd) {
  const result = await runGit(cwd, [
    'status',
    '--porcelain=v1',
    '-z',
    '--untracked-files=all',
  ]);
  const records = String(result.stdout || '').split('\0').filter(Boolean);
  const statusByPath = new Map();
  for (let index = 0; index < records.length; index += 1) {
    const line = records[index];
    if (line.length < 4) continue;
    const x = line[0];
    const y = line[1];
    const filePath = line.slice(3);
    let status;
    if (x === '?' && y === '?') status = '?';
    else if (x === 'A' || y === 'A') status = 'A';
    else if (x === 'D' || y === 'D') status = 'D';
    else status = 'M';
    statusByPath.set(filePath, {
      path: filePath,
      status,
      staged: x !== ' ' && x !== '?',
      modified: y === 'M' || y === 'D',
    });
    if (x === 'R' || y === 'R' || x === 'C' || y === 'C') index += 1;
  }
  return statusByPath;
}

async function readGitDiffPatch(cwd) {
  const [head, untrackedResult] = await Promise.all([
    runGit(cwd, ['rev-parse', '--verify', 'HEAD']),
    runGit(cwd, ['ls-files', '--others', '--exclude-standard', '-z']),
  ]);
  const trackedPatch = head.exitCode === 0
    ? String((await runGit(cwd, ['diff', 'HEAD', '--no-color'])).stdout || '').trim()
    : (await Promise.all([
        runGit(cwd, ['diff', '--cached', '--no-color']),
        runGit(cwd, ['diff', '--no-color']),
      ]))
        .map((result) => String(result.stdout || '').trim())
        .filter(Boolean)
        .join('\n');
  const nullPath = process.platform === 'win32' ? 'NUL' : '/dev/null';
  const untrackedFiles = String(untrackedResult.stdout || '').split('\0').filter(Boolean);
  const untrackedPatches = await mapWithConcurrency(untrackedFiles, 4, async (relativePath) => {
    const result = await runGit(cwd, ['diff', '--no-index', '--no-color', '--', nullPath, relativePath]);
    return String(result.stdout || '').trim();
  });
  return [trackedPatch, ...untrackedPatches].filter(Boolean).join('\n');
}

export async function readGitDiffData(cwd) {
  const [patch, statusByPath, lineStats] = await Promise.all([
    readGitDiffPatch(cwd),
    readGitStatusEntries(cwd),
    readGitLineStats(cwd),
  ]);
  const patchFiles = [];
  const seenPatchFiles = new Set();
  for (const line of patch.split('\n')) {
    const match = line.match(/^diff --git a\/(.+) b\/(.+)$/);
    if (!match) continue;
    const filePath = match[2] || match[1];
    if (!filePath || seenPatchFiles.has(filePath)) continue;
    seenPatchFiles.add(filePath);
    patchFiles.push(filePath);
  }
  const files = patchFiles.map(
    (filePath) => statusByPath.get(filePath) || { path: filePath, status: 'M', staged: false },
  );
  for (const [filePath, entry] of statusByPath.entries()) {
    if (entry.status === '?' && !seenPatchFiles.has(filePath)) files.push(entry);
  }
  return { patch, files, ...lineStats };
}

export async function readGitInfoUncached(cwd, { includeCounts = true, includeWorktrees = false } = {}) {
  const rootCheck = await runGit(cwd, ['rev-parse', '--is-inside-work-tree']);
  if (rootCheck.exitCode !== 0 || String(rootCheck.stdout || '').trim() !== 'true') {
    throw new Error('Not a git repository');
  }
  if (!includeCounts) {
    if (!includeWorktrees) {
      return { isGit: true, branch: await getGitBranch(cwd) };
    }
    const [branch, worktrees] = await Promise.all([
      getGitBranch(cwd),
      getGitWorktrees(cwd),
    ]);
    return { isGit: true, branch, worktrees };
  }

  const [branch, statusByPath, lineStats, worktrees] = await Promise.all([
    getGitBranch(cwd),
    readGitStatusEntries(cwd),
    readGitLineStats(cwd),
    includeWorktrees ? getGitWorktrees(cwd) : Promise.resolve(null),
  ]);
  const files = [...statusByPath.values()];
  let staged = 0;
  let modified = 0;
  let untracked = 0;
  for (const file of files) {
    if (file.status === '?') {
      untracked += 1;
      continue;
    }
    if (file.staged) staged += 1;
    if (file.modified) modified += 1;
  }
  return {
    isGit: true,
    branch,
    dirty: files.length > 0,
    staged,
    modified,
    untracked,
    files,
    ...lineStats,
    ...(includeWorktrees ? { worktrees: worktrees || [] } : {}),
  };
}

export function createGitInfoReader({ loader = readGitInfoUncached, ttlMs = 750, maxSize = 64 } = {}) {
  const cache = new LRUCache({
    max: maxSize,
    ttl: ttlMs,
    fetchMethod: (_key, _stale, { context }) =>
      loader(context.resolved, {
        includeCounts: context.includeCounts,
        includeWorktrees: context.includeWorktrees,
      }),
  });
  const reader = async (cwd, { includeCounts = true, includeWorktrees = false } = {}) => {
    const resolved = path.resolve(String(cwd || '.'));
    const base = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    const key = `${base}:${includeCounts ? 'full' : 'branch'}:${includeWorktrees ? 'wt' : 'no-wt'}`;
    return cache.fetch(key, { context: { resolved, includeCounts, includeWorktrees } });
  };
  reader.clear = () => cache.clear();
  reader.invalidate = (cwd) => {
    if (!cwd) {
      cache.clear();
      return;
    }
    const resolved = path.resolve(String(cwd));
    const base = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    for (const suffix of ['full:wt', 'full:no-wt', 'branch:wt', 'branch:no-wt']) {
      cache.delete(`${base}:${suffix}`);
    }
  };
  return reader;
}

export async function readGitInfoBatch(
  dirs,
  { reader, concurrency = 4, includeCounts = false, includeWorktrees = false } = {},
) {
  if (typeof reader !== 'function') throw new TypeError('reader must be a function');
  const uniqueDirs = [...new Set((Array.isArray(dirs) ? dirs : []).filter(Boolean))];
  const entries = await mapWithConcurrency(uniqueDirs, concurrency, async (dir) => {
    try {
      return [dir, await reader(path.resolve(dir), { includeCounts, includeWorktrees })];
    } catch {
      return [dir, { isGit: false, branch: null, ...(includeWorktrees ? { worktrees: [] } : {}) }];
    }
  });
  return Object.fromEntries(entries);
}

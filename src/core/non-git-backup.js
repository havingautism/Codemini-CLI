import fs from 'node:fs/promises';
import path from 'node:path';
import { normalizePath } from './string-utils.js';

function safeBackupRelativePath(relativePath) {
  return relativePath
    .split('/')
    .map((part) => part.replace(/[<>:"\\|?*\x00-\x1F]/g, '_'))
    .join('/');
}

async function readJson(filePath, fallback) {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

async function writeJson(filePath, value) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

export async function createNonGitBackupManager({ workspaceRoot = process.cwd(), sessionId } = {}) {
  const root = path.resolve(workspaceRoot);
  const id = String(sessionId || '').trim();
  if (!id) return null;
  const backupRoot = path.join(root, '.codemini', 'backups', 'sessions', id);
  const filesRoot = path.join(backupRoot, 'files');
  const manifestPath = path.join(backupRoot, 'manifest.json');
  await fs.mkdir(filesRoot, { recursive: true });
  const manifest = await readJson(manifestPath, {
    version: 1,
    sessionId: id,
    createdAt: new Date().toISOString(),
    files: {}
  });

  manifest.files = Object.assign(Object.create(null), manifest.files);

  async function backupOnce(filePath) {
    const input = normalizePath(String(filePath || '').trim()).replace(/:\d+(?:-\d+)?$/, '');
    if (!input) return { ok: false, reason: 'invalid-path' };
    const target = path.resolve(root, input);
    const relative = path.relative(root, target);
    if (!relative) return { ok: false, reason: 'invalid-path' };
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      return { ok: false, reason: 'outside-workspace' };
    }
    const normalized = normalizePath(relative);
    const existing = manifest.files[normalized];
    let stat;
    try {
      stat = await fs.lstat(target);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      if (existing) return { ...existing, ok: true, reused: true, created: false };
      const entry = {
        path: normalized,
        existed: false,
        backupPath: '',
        backupRelativePath: '',
        createdAt: new Date().toISOString()
      };
      manifest.files[normalized] = entry;
      await writeJson(manifestPath, manifest);
      return { ...entry, ok: true, reused: false, created: false };
    }

    if (existing && !existing.skipped && (existing.directory === true) === stat.isDirectory()) {
      return { ...existing, ok: true, reused: true, created: false };
    }
    if (stat.isDirectory()) {
      const backupRelative = path.relative(target, backupRoot);
      if (backupRelative === '' || (!path.isAbsolute(backupRelative) && backupRelative !== '..'
        && !backupRelative.startsWith(`..${path.sep}`))) {
        return { ok: false, reason: 'directory-contains-checkpoints' };
      }
      const destination = await fs.mkdtemp(path.join(backupRoot, 'directory-'));
      const backupPath = path.join(destination, 'contents');
      try {
        await fs.cp(target, backupPath, { recursive: true, verbatimSymlinks: true });
        const entry = {
          path: normalized,
          existed: true,
          directory: true,
          backupPath,
          backupRelativePath: normalizePath(path.relative(root, backupPath)),
          createdAt: new Date().toISOString()
        };
        manifest.files[normalized] = entry;
        await writeJson(manifestPath, manifest);
        return { ...entry, ok: true, reused: false, created: true };
      } catch (error) {
        if (existing) manifest.files[normalized] = existing;
        else delete manifest.files[normalized];
        await fs.rm(destination, { recursive: true, force: true }).catch(() => {});
        throw error;
      }
    }

    if (!stat.isFile() && !stat.isSymbolicLink()) return { ok: false, reason: 'not-file' };

    const safeRelative = safeBackupRelativePath(normalized);
    const backupPath = path.join(filesRoot, safeRelative);
    await fs.mkdir(path.dirname(backupPath), { recursive: true });
    if (stat.isSymbolicLink()) {
      await fs.cp(target, backupPath, { verbatimSymlinks: true, force: false, errorOnExist: true });
    } else {
      await fs.copyFile(target, backupPath);
    }
    const entry = {
      path: normalized,
      existed: true,
      backupPath,
      backupRelativePath: normalizePath(path.relative(root, backupPath)),
      createdAt: new Date().toISOString()
    };
    manifest.files[normalized] = entry;
    await writeJson(manifestPath, manifest);
    return { ...entry, ok: true, reused: false, created: true };
  }

  return {
    mode: 'non-git-backup',
    workspaceRoot: root,
    sessionId: id,
    backupRoot,
    manifestPath,
    backupOnce
  };
}

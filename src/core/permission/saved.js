import fs from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { atomicWriteUtf8 } from '../atomic-write.js';
import { getBaseConfigDir } from '../paths.js';

function hash(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function savedPermissionWorkspaceKey(workspaceRoot) {
  const absolute = path.resolve(workspaceRoot || process.cwd());
  let canonical = absolute;
  try { canonical = realpathSync(absolute); } catch {}
  return process.platform === 'win32' ? canonical.toLowerCase() : canonical;
}

function savedPermissionsDir(workspaceRoot) {
  return path.join(getBaseConfigDir(), 'permissions', hash(savedPermissionWorkspaceKey(workspaceRoot)));
}

function normalizeGrant(rule) {
  if (rule?.effect !== 'allow' || typeof rule.action !== 'string' || typeof rule.resource !== 'string') return null;
  const action = rule.action.trim();
  const resource = rule.resource.trim();
  return action && resource ? { action, resource, effect: 'allow' } : null;
}

export async function loadSavedPermissions(workspaceRoot) {
  const directory = savedPermissionsDir(workspaceRoot);
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch((error) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const files = entries.filter((entry) => entry.isFile() && /^[a-f0-9]{64}\.json$/.test(entry.name));
  const rules = await Promise.all(files.map(async (file) => {
    try {
      const raw = await fs.readFile(path.join(directory, file.name), 'utf8');
      return normalizeGrant(JSON.parse(raw));
    } catch {
      return null;
    }
  }));
  return rules.filter(Boolean);
}

export async function appendSavedPermissions(workspaceRoot, rules = []) {
  const grants = (Array.isArray(rules) ? rules : []).map(normalizeGrant).filter(Boolean);
  if (!grants.length) return;
  const directory = savedPermissionsDir(workspaceRoot);
  // One file per grant avoids read-modify-write races across processes.
  await Promise.all(grants.map((grant) => {
    const key = hash(JSON.stringify([grant.action, grant.resource]));
    return atomicWriteUtf8(path.join(directory, `${key}.json`), `${JSON.stringify(grant)}\n`);
  }));
}

export function externalDirectoryGrantRules(target) {
  const api = path.win32.isAbsolute(target) && !path.posix.isAbsolute(target) ? path.win32 : path.posix;
  const normalized = api.normalize(target);
  const base = normalized === api.parse(normalized).root ? normalized : normalized.replace(/[\\/]+$/, '');
  const children = base.replace(/\\/g, '/').replace(/\/$/, '') + '/*';
  return [base, children].map((resource) => ({ action: 'external_directory', resource, effect: 'allow' }));
}

export async function listExternalDirectoryGrants(workspaceRoot) {
  const rules = await loadSavedPermissions(workspaceRoot);
  const groups = new Map();
  for (const { action, resource } of rules) {
    if (action !== 'external_directory') continue;
    const base = resource.endsWith('/*') ? resource.slice(0, -1) : resource;
    const [exact, descendants] = externalDirectoryGrantRules(base);
    const key = descendants.resource;
    const group = groups.get(key) || { path: exact.resource, resources: [] };
    if (!resource.endsWith('/*')) group.path = exact.resource;
    group.resources.push(resource);
    groups.set(key, group);
  }
  return {
    paths: [...groups.values()].sort((a, b) => a.path.localeCompare(b.path)),
    otherSavedGrants: rules.filter(rule => rule.action === 'shell').length,
  };
}

export async function removeSavedPermission(workspaceRoot, { action, resource }) {
  const grant = normalizeGrant({ action, resource, effect: 'allow' });
  if (!grant) return false;
  const key = hash(JSON.stringify([grant.action, grant.resource]));
  try {
    await fs.unlink(path.join(savedPermissionsDir(workspaceRoot), `${key}.json`));
    return true;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return false;
  }
}

import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { atomicWriteUtf8 } from '../atomic-write.js';
import { getBaseConfigDir } from '../paths.js';

function hash(value) {
  return createHash('sha256').update(value).digest('hex');
}

async function savedPermissionsDir(workspaceRoot) {
  const absolute = path.resolve(workspaceRoot || process.cwd());
  const canonical = await fs.realpath(absolute).catch(() => absolute);
  const identity = process.platform === 'win32' ? canonical.toLowerCase() : canonical;
  return path.join(getBaseConfigDir(), 'permissions', hash(identity));
}

function normalizeGrant(rule) {
  if (rule?.effect !== 'allow' || typeof rule.action !== 'string' || typeof rule.resource !== 'string') return null;
  const action = rule.action.trim();
  const resource = rule.resource.trim();
  return action && resource ? { action, resource, effect: 'allow' } : null;
}

export async function loadSavedPermissions(workspaceRoot) {
  const directory = await savedPermissionsDir(workspaceRoot);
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
  const directory = await savedPermissionsDir(workspaceRoot);
  // One file per grant avoids read-modify-write races across processes.
  await Promise.all(grants.map((grant) => {
    const key = hash(JSON.stringify([grant.action, grant.resource]));
    return atomicWriteUtf8(path.join(directory, `${key}.json`), `${JSON.stringify(grant)}\n`);
  }));
}

/** Saved grants for one project, each with the file that stores it (for removal). */
export async function listSavedPermissionEntries(workspaceRoot) {
  const directory = await savedPermissionsDir(workspaceRoot);
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch((error) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const files = entries.filter((entry) => entry.isFile() && /^[a-f0-9]{64}\.json$/.test(entry.name));
  const rules = await Promise.all(files.map(async (file) => {
    try {
      const rule = normalizeGrant(JSON.parse(await fs.readFile(path.join(directory, file.name), 'utf8')));
      return rule ? { ...rule, file: file.name } : null;
    } catch {
      return null;
    }
  }));
  return rules.filter(Boolean);
}

/** Remove one saved grant. Returns false when it was not stored. */
export async function removeSavedPermission(workspaceRoot, { action, resource } = {}) {
  const grant = normalizeGrant({ action, resource, effect: 'allow' });
  if (!grant) return false;
  const directory = await savedPermissionsDir(workspaceRoot);
  const key = hash(JSON.stringify([grant.action, grant.resource]));
  try {
    await fs.unlink(path.join(directory, `${key}.json`));
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

/**
 * Group the external_directory allow grants of a project into the paths a
 * person approved. "Always allow" stores both `X` and `X/*`; a rule pair is
 * shown once. Also returns the other saved grants count for context.
 */
export async function listExternalDirectoryGrants(workspaceRoot) {
  const entries = await listSavedPermissionEntries(workspaceRoot);
  const external = entries.filter((entry) => entry.action === 'external_directory' && entry.resource !== '*');
  const byPath = new Map();
  for (const entry of external) {
    const base = entry.resource.replace(/[\\/]\*$/, '');
    if (!byPath.has(base)) byPath.set(base, { path: base, resources: [] });
    byPath.get(base).resources.push(entry.resource);
  }
  return {
    paths: [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path)),
    otherSavedGrants: entries.filter((entry) => entry.action !== 'external_directory').length,
  };
}

/** Grants that "always allow" would have stored for one external path. */
export function externalDirectoryGrantRules(target) {
  const base = String(target || '').trim().replace(/[\\/]+$/, '') || String(target || '').trim();
  return [
    { action: 'external_directory', resource: base, effect: 'allow' },
    { action: 'external_directory', resource: `${base}/*`, effect: 'allow' },
  ];
}

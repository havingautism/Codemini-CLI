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

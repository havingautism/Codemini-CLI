import fs from 'node:fs/promises';
import path from 'node:path';

export function savedFilePath(workspaceRoot) {
  return path.join(path.resolve(workspaceRoot || process.cwd()), '.codemini', 'permission-saved.json');
}

export async function loadSavedPermissions(workspaceRoot) {
  try {
    const raw = await fs.readFile(savedFilePath(workspaceRoot), 'utf8');
    const parsed = JSON.parse(raw);
    const rules = Array.isArray(parsed) ? parsed : parsed?.rules;
    if (!Array.isArray(rules)) return [];
    return rules
      .filter((rule) => rule && typeof rule === 'object')
      .map((rule) => ({
        action: String(rule.action || '*'),
        resource: String(rule.resource || '*'),
        effect: 'allow',
      }));
  } catch (error) {
    if (error && error.code !== 'ENOENT') {
      // Keep going on corrupt or unreadable files.
    }
    return [];
  }
}

export async function appendSavedPermissions(workspaceRoot, rules = []) {
  const additions = (Array.isArray(rules) ? rules : []).filter((rule) => rule && rule.action && rule.resource);
  if (additions.length === 0) return [];
  const current = await loadSavedPermissions(workspaceRoot);
  const next = [...current];
  for (const rule of additions) {
    const exists = next.some((item) => item.action === rule.action && item.resource === rule.resource);
    if (!exists) next.push({ action: rule.action, resource: rule.resource, effect: 'allow' });
  }
  const file = savedFilePath(workspaceRoot);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `${JSON.stringify({ rules: next }, null, 2)}\n`);
  return next;
}

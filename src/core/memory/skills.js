// Procedural memory (diagram block 8). Git keeps SKILL.md files and their
// audit history; SQLite keeps which blob is effective and whether it is
// enabled. Editing or committing a SKILL.md changes nothing at runtime until
// syncSkillsFromGit() records the new effective version.

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { freshRead, sql, writeTx } from './db.js';

function git(repoDir, args) {
  return execFileSync('git', ['-C', repoDir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function frontmatterField(text, field) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!match) return '';
  const line = match[1].split(/\r?\n/).find((entry) => entry.startsWith(`${field}:`));
  return line ? line.slice(field.length + 1).trim().replace(/^['"]|['"]$/g, '') : '';
}

export function syncSkillsFromGit(store, { repoDir, root = 'skills', ref = 'HEAD' } = {}) {
  const commit = git(repoDir, ['rev-parse', ref]).trim();
  const listing = git(repoDir, ['ls-tree', '-r', '--full-tree', commit, '--', root]);
  const found = new Map();
  for (const entry of listing.split('\n').filter(Boolean)) {
    const [meta, filePath] = entry.split('\t');
    const [, type, blob] = meta.split(' ');
    if (type !== 'blob' || path.posix.basename(filePath) !== 'SKILL.md') continue;
    const name = path.posix.basename(path.posix.dirname(filePath));
    const description = frontmatterField(git(repoDir, ['cat-file', '-p', blob]), 'description');
    found.set(name, { name, path: filePath, blob, description });
  }
  return writeTx(store, 'worker', ({ tx }) => {
    const changes = { added: [], updated: [], removed: [] };
    const existing = new Map(sql(store, 'SELECT * FROM mem_skills').all().map((row) => [row.name, row]));
    for (const skill of found.values()) {
      const before = existing.get(skill.name);
      if (before && before.effective_blob === skill.blob) continue;
      sql(store, `INSERT INTO mem_skills(name, path, effective_blob, effective_commit, enabled, description, synced_tx)
        VALUES (:name, :path, :blob, :commit, 1, :description, :tx)
        ON CONFLICT(name) DO UPDATE SET path = excluded.path, effective_blob = excluded.effective_blob,
          effective_commit = excluded.effective_commit, description = excluded.description, synced_tx = excluded.synced_tx`)
        .run({ ...skill, commit, tx });
      (before ? changes.updated : changes.added).push(skill.name);
    }
    for (const name of existing.keys()) {
      if (found.has(name)) continue;
      sql(store, 'UPDATE mem_skills SET enabled = 0, synced_tx = :tx WHERE name = :name').run({ tx, name });
      changes.removed.push(name);
    }
    return { commit, ...changes };
  });
}

export function setSkillEnabled(store, name, enabled) {
  return writeTx(store, 'user', ({ tx }) => Number(sql(store, 'UPDATE mem_skills SET enabled = :enabled, synced_tx = :tx WHERE name = :name')
    .run({ enabled: enabled ? 1 : 0, tx, name }).changes || 0));
}

/** Progressive disclosure, level 1: names and descriptions only. */
export function listEffectiveSkills(store) {
  return freshRead(store, () => sql(store, `SELECT name, description, effective_blob, effective_commit FROM mem_skills
    WHERE enabled = 1 ORDER BY name`).all().map((row) => ({ ...row })));
}

/** Level 2: the effective SKILL.md body, read from Git by blob id (not the working tree). */
export function loadEffectiveSkill(store, { repoDir, name }) {
  const row = freshRead(store, () => sql(store, 'SELECT * FROM mem_skills WHERE name = :name AND enabled = 1').get({ name }));
  if (!row) return null;
  return { name, blob: row.effective_blob, commit: row.effective_commit, body: git(repoDir, ['cat-file', '-p', row.effective_blob]) };
}

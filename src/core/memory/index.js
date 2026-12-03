// SQLite memory engine (prototype). Behind `memory.engine: 'sqlite'`; the
// legacy memory store stays the default and nothing in the runtime calls
// this yet.

import path from 'node:path';
import { getBaseConfigDir } from '../paths.js';
import { createMemoryAccess } from './access.js';
import { openMemoryDatabase } from './db.js';
import { createStubEmbedder } from './embedder.js';
import { createMemoryWorker } from './worker.js';
import { createMemoryWriter } from './writer.js';

export const MEMORY_ENGINES = Object.freeze(['legacy', 'sqlite']);

export function resolveMemoryEngine(config = {}) {
  return config?.memory?.engine === 'sqlite' ? 'sqlite' : 'legacy';
}

export function defaultMemoryDatabasePath() {
  return path.join(getBaseConfigDir(), 'memory', 'memory.sqlite');
}

/** Returns null unless the flag is on, so callers can't use it by accident. */
export function createSqliteMemoryEngine({ config = {}, filePath, principal, embedder, extractor, reviewer, now } = {}) {
  if (resolveMemoryEngine(config) !== 'sqlite') return null;
  const store = openMemoryDatabase(filePath || defaultMemoryDatabasePath(), {
    now,
    vectorExtension: config?.memory?.sqlite?.vector_extension || 'auto',
    vectorExtensionPath: config?.memory?.sqlite?.vector_extension_path || ''
  });
  const activeEmbedder = embedder === undefined ? createStubEmbedder() : embedder;
  return {
    store,
    access: createMemoryAccess(store, { principal, embedder: activeEmbedder }),
    writer: createMemoryWriter(store, { principal }),
    worker: createMemoryWorker(store, { embedder: activeEmbedder, extractor, reviewer }),
    close: () => store.db.close()
  };
}

export { createMemoryAccess } from './access.js';
export { createMemoryWriter, MemoryConflictError, MemoryPermissionError } from './writer.js';
export { createMemoryWorker } from './worker.js';
export { openMemoryDatabase } from './db.js';
export { createStubEmbedder, createOpenAiCompatibleEmbedder } from './embedder.js';
export { admitCandidates } from './admission.js';
export { buildCoreSnapshot, planSnapshotRefresh } from './core-snapshot.js';
export { renderMarkdownView } from './markdown-view.js';
export { syncSkillsFromGit, listEffectiveSkills, loadEffectiveSkill, setSkillEnabled } from './skills.js';

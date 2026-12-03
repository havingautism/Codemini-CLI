import path from 'node:path';
import { loadConfig } from '../core/config-store.js';
import { getRuntimeMemoryEngine } from '../core/memory/runtime.js';
import { migrateLegacyMemoryStore } from '../core/memory/migrate-legacy.js';

function usage() {
  console.log(`Usage:
  codemini memory migrate [--dry-run] [--project <dir>] [--backup-dir <dir>]
    Import the legacy memory store into the SQLite engine (memory.engine = sqlite).
    Idempotent; backs up the target database before writing.`);
}

function option(args, name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

export async function handleMemory(args = []) {
  const [sub, ...rest] = args;
  if (sub !== 'migrate') { usage(); return; }
  const config = await loadConfig();
  // Migration targets the sqlite engine even before the flag is switched on.
  const sqliteConfig = { ...config, memory: { ...config.memory, engine: 'sqlite' } };
  const workspaceRoot = path.resolve(option(rest, '--project') || process.cwd());
  const engine = getRuntimeMemoryEngine({ config: sqliteConfig, workspaceRoot });
  const report = await migrateLegacyMemoryStore(engine, {
    workspaceRoot,
    dryRun: rest.includes('--dry-run'),
    backupDir: option(rest, '--backup-dir')
  });
  console.log(JSON.stringify({ ...report, items: report.items.length }, null, 2));
}

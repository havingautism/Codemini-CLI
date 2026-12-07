import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../core/config-store.js';
import { getRuntimeMemoryEngine } from '../core/memory/runtime.js';
import { createSqliteMemoryEngine, defaultMemoryDatabasePath } from '../core/memory/index.js';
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
  // Explicit migrate still runs if memory.enabled is false (auto-migrate does not).
  const sqliteConfig = { ...config, memory: { ...config.memory, engine: 'sqlite', enabled: true } };
  const workspaceRoot = path.resolve(option(rest, '--project') || process.cwd());
  const dryRun = rest.includes('--dry-run');
  const target = path.resolve(config?.memory?.sqlite?.path || defaultMemoryDatabasePath());
  // A dry run must not create the target database: plan against an
  // in-memory engine when it does not exist yet.
  const engine = dryRun && !fs.existsSync(target)
    ? createSqliteMemoryEngine({ config: sqliteConfig, filePath: ':memory:', workspaceRoot })
    : getRuntimeMemoryEngine({ config: sqliteConfig, workspaceRoot });
  const report = await migrateLegacyMemoryStore(engine, {
    workspaceRoot,
    dryRun,
    backupDir: option(rest, '--backup-dir')
  });
  console.log(JSON.stringify({ ...report, items: report.items.length }, null, 2));
}

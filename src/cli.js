import { handleChat } from './commands/chat.js';
import { handleRun } from './commands/run.js';
import { handleConfig } from './commands/config.js';
import { handleDoctor } from './commands/doctor.js';
import { handleSkill } from './commands/skill.js';
import { handleWeb } from './commands/web.js';
import { handleHarness } from './commands/harness.js';
import { handleSchedule } from './commands/schedule.js';
import { handleFeishu } from './commands/feishu.js';
import { handleMemory } from './commands/memory.js';
import { VERSION } from './core/version.js';

function printHelp() {
  console.log(`codemini ${VERSION}
Usage:
  codemini [prompt] [--plain] [--model <name>] [--fast]
  codemini chat [prompt] [--plain] [--model <name>] [--fast]
  codemini run <task> [--model <name>] [--fast] [--approval review|auto|no-review] [--image <path>]... [--file <path>]... [--stdin]
    Approval modes: review asks you when interactive, auto uses Auto Review, and no-review keeps active access limits.
  codemini run --harness <role> <task> [--model <name>] [--fast]
  codemini run --pipeline <task> [--model <name>] [--fast]
  codemini web [--port <port>] [--project <path>] [--session <id>] [--model <name>] [--no-open] [--host [addr]] [--allowed-host <name>]
  codemini --web [--port <port>] [--project <path>] [--session <id>] [--model <name>] [--no-open] [--host [addr]] [--allowed-host <name>]
  codemini config set|get|list <key> [value]
  codemini harness replay <episode-id>
  codemini harness metrics [--limit <n>]
  codemini doctor
  codemini schedule start|status
  codemini feishu run <key> <task> [--image <path>]... [--file <path>]... [--stdin]|sessions [--all]|reset <key>
  codemini memory migrate [--dry-run] [--project <dir>] [--backup-dir <dir>]
  codemini skill list|install|enable|disable|inspect|reindex
  codemini --version
  codemini --help`);
}

export async function runCli(args) {
  const [command, ...rest] = args;
  const knownCommands = new Set(['chat', 'run', 'config', 'doctor', 'skill', 'web', 'harness', 'schedule', 'feishu', 'memory']);

  if (!command || command === '--help' || command === '-h') {
    if (!command) {
      await handleChat([]);
      return;
    }
    printHelp();
    return;
  }

  if (command === '--version' || command === '-v' || command === 'version') {
    console.log(VERSION);
    return;
  }

  if (command === '--web' || command === '-web') {
    await handleWeb(rest);
    return;
  }

  if (!knownCommands.has(command)) {
    await handleChat(args);
    return;
  }

  switch (command) {
    case 'schedule':
      await handleSchedule(rest);
      return;
    case 'feishu':
      await handleFeishu(rest);
      return;
    case 'memory':
      await handleMemory(rest);
      return;
    case 'chat':
      await handleChat(rest);
      return;
    case 'run':
      await handleRun(rest);
      return;
    case 'config':
      await handleConfig(rest);
      return;
    case 'doctor':
      await handleDoctor();
      return;
    case 'skill':
      await handleSkill(rest);
      return;
    case 'web':
      await handleWeb(rest);
      return;
    case 'harness':
      await handleHarness(rest);
      return;
  }
}

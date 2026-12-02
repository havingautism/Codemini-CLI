import { createInterface } from 'node:readline';

export function parseFeishuFlags(args, removedMessage) {
  const flags = { project: '', approval: '', all: false, output: 'text', cancelOnStdin: false, stdin: false, attachments: [], rest: [] };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--') {
      flags.rest.push(...args.slice(index + 1));
      break;
    }
    if (arg === '--project') flags.project = args[++index] || '';
    else if (arg === '--approval') flags.approval = String(args[++index] || '').replace('-', '_');
    else if (arg === '--output') {
      flags.output = args[++index];
      if (!['text', 'ndjson'].includes(flags.output)) throw new Error('--output must be text or ndjson');
    } else if (arg === '--cancel-on-stdin') flags.cancelOnStdin = true;
    else if (arg === '--image' || arg === '--file') {
      const value = args[++index];
      if (value == null || value === '--') throw new Error(`${arg} needs a file path`);
      flags.attachments.push({ kind: arg.slice(2), value });
    } else if (arg === '--stdin') flags.stdin = true;
    else if (arg === '--all') flags.all = true;
    else if (arg === '--post') throw new Error(`--post ${removedMessage}`);
    else flags.rest.push(arg);
  }
  if (flags.stdin && flags.cancelOnStdin) throw new Error('--stdin and --cancel-on-stdin both read stdin; use one');
  if (flags.approval && !['review', 'auto', 'full_access'].includes(flags.approval)) throw new Error('--approval must be review, auto or full-access');
  return flags;
}

export function writeFeishuReply(text, output, stdout = process.stdout) {
  const line = output === 'ndjson' ? JSON.stringify({ type: 'reply', text }) : text;
  return new Promise((resolve, reject) => {
    stdout.write(`${line}\n`, (error) => error ? reject(error) : resolve());
  });
}

export function listenForFeishuCancel(stop, input = process.stdin) {
  const reader = createInterface({ input, terminal: false });
  reader.on('line', (line) => {
    if (line.trim() === 'stop') stop();
  });
  return () => reader.close();
}

/** Whole stdin as UTF-8 (task text for `--stdin`). */
export async function readStdinText(input = process.stdin) {
  const chunks = [];
  for await (const chunk of input) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

import { createInterface } from 'node:readline';

export function parseFeishuFlags(args, removedMessage) {
  const flags = { project: '', approval: '', all: false, output: 'text', cancelOnStdin: false, rest: [] };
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
    else if (arg === '--all') flags.all = true;
    else if (arg === '--post') throw new Error(`--post ${removedMessage}`);
    else flags.rest.push(arg);
  }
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

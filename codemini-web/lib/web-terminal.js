import { fork } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import stripAnsiText from 'strip-ansi';
import { platformShellDefault, resolveShell } from '../../src/core/shell.js';
import { ensureNodePtySpawnHelperExecutable } from './node-pty-spawn-helper.js';
export {
  buildPowerShellColorBootstrap,
  buildTerminalColorEnv,
} from './terminal-env.js';

const MAX_TRANSCRIPT_CHARS = 1_000_000;
const MAX_LINES = 2000;
const DEFAULT_COLS = 100;
const DEFAULT_ROWS = 30;
const HOST_FILE = fileURLToPath(new URL('./web-terminal-host.js', import.meta.url));
const sessions = new Map();
const closedTabs = new Set();
let terminalHost = null;

export function stripAnsi(text = '') {
  return stripAnsiText(String(text || ''));
}

export function shellPrompt(shell = 'pwsh', cwd = '') {
  const resolvedCwd = String(cwd || '').trim();
  if (/^pwsh$|powershell/i.test(shell)) {
    return resolvedCwd ? `PS ${resolvedCwd}>` : 'PS>';
  }
  if (/^cmd$/i.test(shell)) {
    return resolvedCwd ? `${resolvedCwd}>` : '>';
  }
  return '$';
}

export function formatTerminalPlainText(lines = [], { cwd = '', shell = 'pwsh' } = {}) {
  const header = [shell, cwd].filter(Boolean).join(' · ');
  const values = Array.isArray(lines) ? lines : [];
  const startsWithHeader =
    header &&
    values[0]?.kind === 'sys' &&
    String(values[0]?.text || '').trim() === header;
  const body = values
    .map((line) => {
      const text = String(line?.text ?? '');
      if (line?.kind === 'in') return `${shellPrompt(shell, cwd)} ${text}`;
      return text;
    })
    .join('\n');
  return header && !startsWithHeader ? `${header}\n${body}` : body;
}

function sessionKey(cwd, terminalId = '') {
  const directory = path.resolve(String(cwd || process.cwd()));
  return terminalId ? `${directory}\0${terminalId}` : directory;
}

function terminalShell(configured) {
  const shellDefault = platformShellDefault(configured);
  const spec = resolveShell(shellDefault);
  const base = path.basename(spec.command).replace(/\.exe$/i, '');
  return { shellDefault, shell: base || 'shell' };
}

function broadcast(session, event) {
  const payload = `data: ${JSON.stringify(event)}\n\n`;
  for (const client of session.clients) {
    try {
      client.write(payload);
    } catch {
      session.clients.delete(client);
    }
  }
}

function appendTranscript(session, data) {
  session.transcript += String(data || '');
  if (session.transcript.length > MAX_TRANSCRIPT_CHARS) {
    session.transcript = session.transcript.slice(-MAX_TRANSCRIPT_CHARS);
  }
}

function pushLine(session, line) {
  session.lines.push(line);
  if (session.lines.length > MAX_LINES) {
    session.lines.splice(0, session.lines.length - MAX_LINES);
  }
}

function handleHostMessage(message) {
  const session = sessions.get(message?.key);
  if (!session) return;
  if (message.type === 'ready') {
    session.connected = true;
    broadcast(session, { type: 'status', connected: true });
    return;
  }
  if (message.type === 'data') {
    appendTranscript(session, message.data);
    broadcast(session, { type: 'data', data: message.data });
    return;
  }
  if (message.type === 'error') {
    const data = `\r\n\u001b[31m[terminal error: ${message.error}]\u001b[0m\r\n`;
    session.connected = false;
    appendTranscript(session, data);
    broadcast(session, { type: 'data', data });
    broadcast(session, { type: 'status', connected: false });
    return;
  }
  if (message.type === 'exit') {
    session.connected = false;
    session.command = '';
    const suffix = message.signal
      ? `signal ${message.signal}`
      : `code ${message.exitCode}`;
    const color = Number(message.exitCode) === 0 && !message.signal ? 32 : 31;
    const data = `\r\n\u001b[${color}m[terminal exited with ${suffix}]\u001b[0m\r\n`;
    appendTranscript(session, data);
    broadcast(session, { type: 'data', data });
    broadcast(session, { type: 'status', connected: false });
  }
}

const pendingHostMessages = [];

function flushHostQueue(host = terminalHost) {
  if (!host?.connected) return;
  while (pendingHostMessages.length > 0) {
    host.send(pendingHostMessages.shift());
  }
}

function terminalHostExecArgv(argv = process.execArgv) {
  const filtered = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--input-type' || arg.startsWith('--input-type=')) {
      if (arg === '--input-type') i += 1;
      continue;
    }
    if (arg === '--eval' || arg === '-e' || arg === '--print' || arg === '-p') {
      i += 1;
      continue;
    }
    filtered.push(arg);
  }
  return filtered;
}

function enqueueHostMessage(message) {
  if (message?.type === 'resize') {
    const index = pendingHostMessages.findIndex(
      (item) => item?.type === 'resize' && item.key === message.key,
    );
    if (index >= 0) pendingHostMessages.splice(index, 1);
  }
  pendingHostMessages.push(message);
}

function ensureHost() {
  if (terminalHost) return terminalHost;
  ensureNodePtySpawnHelperExecutable();
  const host = fork(HOST_FILE, [], {
    cwd: process.cwd(),
    env: process.env,
    execArgv: terminalHostExecArgv(),
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  terminalHost = host;
  host.on('message', (message) => {
    if (message?.type === 'host-ready') {
      flushHostQueue(host);
      return;
    }
    handleHostMessage(message);
  });
  host.on('spawn', () => flushHostQueue(host));
  host.on('exit', () => {
    if (terminalHost !== host) return;
    terminalHost = null;
    pendingHostMessages.length = 0;
    for (const session of sessions.values()) {
      session.connected = false;
      broadcast(session, { type: 'status', connected: false });
    }
  });
  return host;
}

function sendToHost(message) {
  const host = ensureHost();
  if (host.connected) {
    flushHostQueue(host);
    host.send(message);
    return;
  }
  enqueueHostMessage(message);
}

function spawnSession(session) {
  sendToHost({
    type: 'spawn',
    key: session.key,
    cwd: session.cwd,
    shellDefault: session.shellDefault,
    cols: session.cols,
    rows: session.rows,
  });
}

function ensureSession(cwd, shellDefault = 'powershell', terminalId = '') {
  const key = sessionKey(cwd, terminalId);
  if (closedTabs.has(key)) return null;
  let session = sessions.get(key);
  if (!session) {
    session = {
      key,
      cwd: path.resolve(String(cwd || process.cwd())),
      ...terminalShell(shellDefault),
      clients: new Set(),
      transcript: '',
      lines: [],
      command: '',
      connected: false,
      cols: DEFAULT_COLS,
      rows: DEFAULT_ROWS,
    };
    sessions.set(key, session);
    spawnSession(session);
  } else if (!session.connected) {
    Object.assign(session, terminalShell(shellDefault || session.shellDefault));
    spawnSession(session);
  }
  return session;
}

function snapshot(session) {
  if (!session) return null;
  return {
    cwd: session.cwd,
    shell: session.shell,
    connected: session.connected,
    running: Boolean(session.command),
    command: session.command,
    data: session.transcript,
    lines: [...session.lines],
    cols: session.cols,
    rows: session.rows,
  };
}

export function getTerminalSnapshot(cwd, shellDefault = 'powershell', terminalId = '') {
  return snapshot(ensureSession(cwd, shellDefault, terminalId));
}

export function subscribeTerminal(cwd, res, shellDefault = 'powershell', terminalId = '') {
  const session = ensureSession(cwd, shellDefault, terminalId);
  if (!session) {
    res.end();
    return;
  }
  session.clients.add(res);
  res.write(
    `data: ${JSON.stringify({
      type: 'snapshot',
      snapshot: snapshot(session),
    })}\n\n`,
  );
  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(heartbeat);
    }
  }, 15000);
  const cleanup = () => {
    clearInterval(heartbeat);
    session.clients.delete(res);
  };
  res.on('close', cleanup);
  res.on('error', cleanup);
  return cleanup;
}

function findInteractiveSession(cwd, shellDefault, terminalId) {
  return terminalId ? sessions.get(sessionKey(cwd, terminalId)) : ensureSession(cwd, shellDefault);
}

export function writeTerminalInput(cwd, data, shellDefault = 'powershell', terminalId = '') {
  const session = findInteractiveSession(cwd, shellDefault, terminalId);
  if (!session) return { ok: false, error: 'Terminal tab is closed' };
  const input = String(data ?? '');
  if (!input) return { ok: true, written: 0 };
  sendToHost({ type: 'input', key: session.key, data: input });
  return { ok: true, written: input.length };
}

export function resizeTerminal(
  cwd,
  cols,
  rows,
  shellDefault = 'powershell',
  terminalId = '',
) {
  const session = findInteractiveSession(cwd, shellDefault, terminalId);
  if (!session) return { ok: false, error: 'Terminal tab is closed' };
  const nextCols = Math.max(20, Math.min(500, Number(cols) || DEFAULT_COLS));
  const nextRows = Math.max(5, Math.min(200, Number(rows) || DEFAULT_ROWS));
  session.cols = nextCols;
  session.rows = nextRows;
  sendToHost({
    type: 'resize',
    key: session.key,
    cols: nextCols,
    rows: nextRows,
  });
  return { ok: true, cols: nextCols, rows: nextRows };
}

export function clearTerminal(cwd, shellDefault = 'powershell', terminalId = '') {
  const session = findInteractiveSession(cwd, shellDefault, terminalId);
  if (!session) return null;
  session.transcript = '';
  session.lines = [];
  sendToHost({ type: 'clear', key: session.key });
  return snapshot(session);
}

export function restartTerminal(cwd, shellDefault = 'powershell', terminalId = '') {
  const session = findInteractiveSession(cwd, shellDefault, terminalId);
  if (!session) return { ok: false, error: 'Terminal tab is closed' };
  Object.assign(session, terminalShell(shellDefault || session.shellDefault));
  session.command = '';
  session.transcript = '';
  session.lines = [];
  session.connected = false;
  sendToHost({
    type: 'restart',
    key: session.key,
    cwd: session.cwd,
    shellDefault: session.shellDefault,
    cols: session.cols,
    rows: session.rows,
  });
  const state = snapshot(session);
  broadcast(session, { type: 'snapshot', snapshot: state });
  return { ok: true, snapshot: state };
}

export function stopTerminal(cwd, shellDefault = 'powershell', terminalId = '') {
  const session = findInteractiveSession(cwd, shellDefault, terminalId);
  if (!session) return { ok: false, error: 'Terminal tab is closed' };
  const cmd = session.command;
  sendToHost({ type: 'input', key: session.key, data: '\x03' });
  session.command = '';
  if (cmd) {
    pushLine(session, {
      kind: 'sys',
      text: `stopped: ${cmd}`,
      at: Date.now(),
    });
  }
  return {
    ok: true,
    stopped: true,
    snapshot: snapshot(session),
  };
}

/**
 * Compatibility helper for API callers and tests. The browser terminal writes
 * keystrokes through writeTerminalInput instead.
 */
export function runTerminalCommand({
  cwd,
  command,
  shellDefault = 'powershell',
  terminalId = '',
} = {}) {
  const text = String(command || '').trim();
  if (!text) return { ok: false, error: 'command is required' };
  const session = ensureSession(cwd, shellDefault, terminalId);
  if (!session) return { ok: false, error: 'Terminal tab is closed' };
  session.command = text;
  pushLine(session, { kind: 'in', text, at: Date.now() });
  sendToHost({ type: 'input', key: session.key, data: `${text}\r` });
  return { ok: true, snapshot: snapshot(session) };
}

export function closeTerminal(cwd, terminalId) {
  if (!terminalId) return { ok: false, error: 'Terminal tab ID is required' };
  const key = sessionKey(cwd, terminalId);
  closedTabs.add(key);
  if (closedTabs.size > 256) closedTabs.delete(closedTabs.values().next().value);
  const session = sessions.get(key);
  if (session) {
    sessions.delete(key);
    for (const client of session.clients) client.end();
    if (terminalHost) sendToHost({ type: 'close', key });
  }
  return { ok: true };
}

export function closeTerminalsUnderDir(targetDir) {
  const raw = String(targetDir || '').trim();
  if (!raw) return 0;
  const resolvedTarget = path.resolve(raw);
  const targetNorm = process.platform === 'win32'
    ? resolvedTarget.toLowerCase()
    : resolvedTarget;
  const targetPrefix = targetNorm.endsWith(path.sep) ? targetNorm : `${targetNorm}${path.sep}`;
  let closedCount = 0;
  for (const [key, session] of [...sessions.entries()]) {
    const cwdResolved = path.resolve(String(session?.cwd || ''));
    const cwdNorm = process.platform === 'win32' ? cwdResolved.toLowerCase() : cwdResolved;
    if (cwdNorm === targetNorm || cwdNorm.startsWith(targetPrefix)) {
      sessions.delete(key);
      for (const client of session.clients) client.end();
      if (terminalHost) sendToHost({ type: 'close', key });
      closedCount += 1;
    }
  }
  return closedCount;
}

/** Close the interactive terminal host during server shutdown. */
export async function disposeTerminals() {
  sessions.clear();
  closedTabs.clear();
  pendingHostMessages.length = 0;
  const host = terminalHost;
  terminalHost = null;
  if (!host) return;
  await new Promise((resolve) => {
    const timeout = setTimeout(resolve, 2000);
    host.once('exit', () => {
      clearTimeout(timeout);
      resolve();
    });
    try {
      host.kill();
    } catch {
      clearTimeout(timeout);
      resolve();
    }
  });
}

export const _resetTerminalSessionsForTests = disposeTerminals;

process.once('exit', () => {
  try {
    terminalHost?.kill();
  } catch {}
});

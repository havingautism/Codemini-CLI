import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, message, timeout = 10000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await delay(25);
  }
  throw new Error(message);
}

const sse = (delta, finish = null) => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;

test('Web stop then send keeps one conversation and never drops the next prompt', { timeout: 120000 }, async (t) => {
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-web-stop-send-'));
  process.env.CODEMINI_GLOBAL_DIR = directory;
  // Read the server's database directly so this process starts no store timers.
  const loadSession = async (sessionId) => {
    const db = new DatabaseSync(path.join(directory, 'codemini.sqlite'), { readOnly: true });
    try {
      const rows = db.prepare('SELECT payload_json FROM session_messages WHERE session_id = ? ORDER BY ordinal').all(sessionId);
      return { messages: rows.map((row) => JSON.parse(row.payload_json)) };
    } finally {
      db.close();
    }
  };
  const bodies = [];
  const streams = new Set();
  const gateway = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || '{}');
    bodies.push(body);
    if (body.stream === false) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'Stop test' } }] }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const last = body.messages?.at(-1);
    if (/SLOW-TURN/.test(JSON.stringify(last?.content || ''))) {
      const timer = setInterval(() => res.write(sse({ content: '.' })), 30);
      streams.add(timer);
      res.on('close', () => { clearInterval(timer); streams.delete(timer); });
      return;
    }
    res.end(sse({ content: 'ok' }) + sse({}, 'stop') + 'data: [DONE]\n\n');
  });
  let web;
  t.after(async () => {
    if (web && web.exitCode === null && web.signalCode === null) { const exited = once(web, 'exit'); web.kill(); await exited; }
    // Helpers the server spawned may still hold its stdio pipes.
    web?.stdout?.destroy();
    web?.stderr?.destroy();
    for (const timer of streams) clearInterval(timer);
    gateway.closeAllConnections();
    await new Promise((resolve) => gateway.close(resolve));
    if (previous === undefined) delete process.env.CODEMINI_GLOBAL_DIR; else process.env.CODEMINI_GLOBAL_DIR = previous;
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  });
  await new Promise((resolve) => gateway.listen(0, '127.0.0.1', resolve));
  await fs.writeFile(path.join(directory, 'config.json'), JSON.stringify({
    gateway: { base_url: `http://127.0.0.1:${gateway.address().port}/v1`, api_key: 'local-test', max_retries: 0, timeout_ms: 20000 },
    sdk: { provider: 'openai-compatible' }, model: { name: 'stop-test', reasoning_enabled: false },
    execution: { mode: 'normal', approval_mode: 'auto' }, sandbox: { enabled: false },
    memory: { enabled: false, background_review: { enabled: false } }, ui: { language: 'en', reply_language: 'en' },
  }));
  const reservation = http.createServer();
  await new Promise((resolve) => reservation.listen(0, '127.0.0.1', resolve));
  const port = reservation.address().port;
  await new Promise((resolve) => reservation.close(resolve));
  web = fork(new URL('../codemini-web/server.js', import.meta.url), ['--port', String(port), '--no-open'], {
    cwd: directory, env: { ...process.env, HOME: directory, USERPROFILE: directory }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  let output = '';
  web.stdout.on('data', (data) => { output += data; });
  web.stderr.on('data', (data) => { output += data; });
  const ready = await Promise.race([
    once(web, 'message').then(([message]) => message),
    once(web, 'exit').then(([code]) => { throw new Error(`Web exit ${code}: ${output}`); }),
  ]);
  const origin = `http://127.0.0.1:${port}`;
  const token = (await fs.readFile(ready.tokenPath, 'utf8')).trim();
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const post = async (pathname, body) => {
    const res = await fetch(origin + pathname, { method: 'POST', headers, body: JSON.stringify(body) });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  const sidebarIds = async () => {
    const res = await fetch(origin + '/api/sessions/sidebar', { headers });
    return new Set((await res.json()).sessions.map((session) => session.id));
  };
  const idle = (sessionId) => async () => {
    const res = await fetch(`${origin}/api/state?sessionId=${encodeURIComponent(sessionId)}`, { headers });
    const state = await res.json();
    return state && state.busy === false;
  };

  // Each trial: send a slow turn, stop it after `stopAfterMs`, send again on the
  // same session id at once (the race) or after the stop settles.
  const trials = [];
  for (let i = 0; i < 4; i += 1) trials.push({ stopAfterMs: 200, label: 'after streaming' });
  for (let i = 0; i < 4; i += 1) trials.push({ stopAfterMs: 0, label: 'immediately' });
  for (const [index, trial] of trials.entries()) {
    const before = await sidebarIds();
    const { json: created } = await post('/api/sessions/new', {});
    const sessionId = created.sessionId;
    if (index % 2 === 1) {
      assert.equal((await post('/api/chat/message', { sessionId, text: `warmup ${index}`, messageId: `w-${index}` })).status, 202);
      await until(idle(sessionId), 'warmup finished');
    }
    assert.equal((await post('/api/chat/message', { sessionId, text: `SLOW-TURN ${index}`, messageId: `s-${index}` })).status, 202);
    if (trial.stopAfterMs) await delay(trial.stopAfterMs);
    assert.equal((await post('/api/abort', { sessionId })).status, 200);
    const next = await post('/api/chat/message', { sessionId, text: `NEXT ${index}`, messageId: `n-${index}` });
    // The server holds the prompt until the stopped turn has unwound, so it
    // is accepted and must then actually run (no silent 202).
    assert.equal(next.status, 202, `trial ${index} (${trial.label}): next prompt accepted`);
    await until(async () => {
      const session = await loadSession(sessionId);
      const at = session.messages.findIndex((message) => message.role === 'user' && message.content === `NEXT ${index}`);
      return at >= 0 && session.messages.slice(at + 1).some((message) => message.role === 'assistant');
    }, `trial ${index} (${trial.label}): NEXT prompt stored with a reply`);
    const added = [...await sidebarIds()].filter((id) => !before.has(id));
    assert.deepEqual(added, [sessionId], `trial ${index} (${trial.label}): one conversation in the sidebar`);
    const stopped = (await loadSession(sessionId)).messages.find((message) => String(message.content || '').startsWith('SLOW-TURN'));
    if (stopped) assert.equal(stopped.local_only, true, 'stopped prompt is display-only');
  }
  const slowAfterStop = bodies.filter((body, i) => i > 0 && body?.stream !== false
    && JSON.stringify(body?.messages?.at(-1)?.content || '').includes('NEXT')
    && JSON.stringify(body.messages).includes('SLOW-TURN'));
  assert.equal(slowAfterStop.length, 0, 'stopped prompts never reach the model again');
});

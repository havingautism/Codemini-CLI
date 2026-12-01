import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fork } from 'node:child_process';
import { once } from 'node:events';

test('Web Soul API creates, activates and uses a Chinese soul and reports failures with codes', { timeout: 45_000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-web-soul-'));
  const project = path.join(directory, 'project');
  await fs.mkdir(project);
  const requests = [];
  const provider = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push(JSON.parse(body));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  let child;
  t.after(async () => {
    if (child && child.exitCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    provider.closeAllConnections();
    await new Promise(resolve => provider.close(resolve));
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  });
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  await fs.writeFile(path.join(directory, 'config.json'), JSON.stringify({
    gateway: { base_url: `http://127.0.0.1:${provider.address().port}/v1`, api_key: 'local-test', max_retries: 0 },
    sdk: { provider: 'openai-compatible' }, model: { name: 'qa-local', reasoning_enabled: false },
    execution: { mode: 'normal' }, sandbox: { enabled: false },
    memory: { enabled: false, background_review: { enabled: false } },
    ui: { language: 'en', reply_language: 'en' },
  }));
  await fs.writeFile(path.join(directory, 'secret.md'), 'outside');
  const reservation = http.createServer();
  await new Promise(resolve => reservation.listen(0, '127.0.0.1', resolve));
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  let log = '';
  child = fork(new URL('../codemini-web/server.js', import.meta.url), ['--port', String(port), '--project', project, '--no-open'], {
    env: { ...process.env, CODEMINI_GLOBAL_DIR: directory }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  child.stdout.on('data', data => { log += data; });
  child.stderr.on('data', data => { log += data; });
  const ready = await Promise.race([
    once(child, 'message').then(([message]) => message),
    once(child, 'exit').then(([code]) => { throw new Error(`Web server exited ${code}: ${log}`); }),
  ]);
  const origin = `http://127.0.0.1:${port}`;
  const token = (await fs.readFile(ready.tokenPath, 'utf8')).trim();
  const login = await fetch(origin + '/auth', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const api = async (url, { method, body } = {}) => {
    const response = await fetch(origin + url, {
      method: method || (body === undefined ? 'GET' : 'POST'),
      headers: { cookie, origin, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json() };
  };
  const name = '温柔猫';
  const encoded = encodeURIComponent(name);

  const created = await api('/api/souls/create', { body: { name, content: '说话温柔', category: 'daily' } });
  assert.deepEqual(created, { status: 200, data: { ok: true, name, category: 'daily' } });
  const listed = (await api('/api/souls')).data.find(soul => soul.name === name);
  assert.equal(listed?.category, 'daily');
  assert.equal((await api(`/api/souls/${encoded}/content?category=daily`)).data.content, '说话温柔');

  const failures = [
    [{ name: '温柔猫', content: 'x', category: 'coding' }, 409, 'soul_exists'],
    [{ name: 'SOFT', content: 'x', category: 'coding' }, 409, 'soul_builtin_conflict'],
    [{ name: 'a/b', content: 'x' }, 400, 'soul_name_invalid_chars'],
    [{ name: 'nul.txt', content: 'x' }, 400, 'soul_name_reserved'],
    [{ name: 'tail.', content: 'x' }, 400, 'soul_name_edge'],
    [{ name: 'x', content: '' }, 400, 'soul_content_missing'],
    [{ name: '', content: 'x' }, 400, 'soul_name_empty'],
  ];
  for (const [body, status, code] of failures) {
    const result = await api('/api/souls/create', { body });
    assert.equal(result.status, status, JSON.stringify(body));
    assert.equal(result.data.code, code, JSON.stringify(body));
    assert.ok(result.data.message);
  }

  for (const target of ['..%2Fsecret', '..%2F..%2Fsecret', '..%5Csecret']) {
    assert.equal((await api(`/api/souls/${target}/content`)).status, 404, target);
    assert.equal((await api(`/api/souls/${target}/content`, { method: 'PUT', body: { content: 'pwned' } })).status, 404, target);
    assert.equal((await api(`/api/souls/${target}`, { method: 'DELETE' })).status, 404, target);
  }
  // A malformed escape is refused without crashing the server.
  assert.ok([400, 404].includes((await api('/api/souls/%E0%A4%A/content')).status));
  assert.equal(await fs.readFile(path.join(directory, 'secret.md'), 'utf8'), 'outside');
  assert.equal((await api('/api/souls/activate', { body: { name: '../secret', category: 'daily' } })).status, 404);

  assert.equal((await api(`/api/souls/${encoded}/content`, { method: 'PUT', body: { content: '更温柔' } })).status, 200);
  assert.deepEqual((await api('/api/souls/activate', { body: { name, category: 'daily' } })).data, { ok: true, category: 'daily', name });
  const config = JSON.parse(await fs.readFile(path.join(directory, 'config.json'), 'utf8'));
  assert.equal(config.soul.daily, name);
  assert.equal((await api('/api/souls')).data.find(soul => soul.name === name).active, true);

  const { data: session } = await api('/api/sessions/new', { body: { projectDir: project } });
  const accepted = await api('/api/chat/message', { body: { sessionId: session.sessionId, text: 'QA_SOUL_UNICODE', attachmentIds: [] } });
  assert.equal(accepted.status, 202, JSON.stringify(accepted));
  const deadline = Date.now() + 10_000;
  let sent;
  while (!sent && Date.now() < deadline) {
    sent = requests.find(body => JSON.stringify(body.messages).includes('QA_SOUL_UNICODE'));
    if (!sent) await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.ok(sent, 'model request was not sent');
  assert.match(sent.messages[0].content, /\[Soul preset: 温柔猫 · daily\]\n更温柔/);

  assert.equal((await api(`/api/souls/${encoded}`, { method: 'DELETE' })).status, 200);
  const afterDelete = JSON.parse(await fs.readFile(path.join(directory, 'config.json'), 'utf8'));
  assert.equal(afterDelete.soul.daily, 'Default');
  assert.equal((await api(`/api/souls/${encoded}/content`)).status, 404);
});

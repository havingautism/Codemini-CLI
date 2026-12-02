import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFeishuFlags } from '../src/core/feishu/cli-io.js';

const cli = fileURLToPath(new URL('../bin/coder.js', import.meta.url));

test('Feishu options end at -- and preserve option-shaped task text', () => {
  const flags = parseFeishuFlags(
    ['p2p:ou_test', '--output', 'ndjson', '--cancel-on-stdin', '--', '--post', '--all', '--approval'],
    'removed',
  );
  assert.equal(flags.output, 'ndjson');
  assert.equal(flags.cancelOnStdin, true);
  assert.deepEqual(flags.rest, ['p2p:ou_test', '--post', '--all', '--approval']);
  assert.throws(() => parseFeishuFlags(['--output', 'unknown']), /--output must be/);
  const attached = parseFeishuFlags(['p2p:ou_test', '--image', 'a.png', '--file', 'b.md', '--image', 'c.jpg', '--', '--image', 'x']);
  assert.deepEqual(attached.attachments, [{ kind: 'image', value: 'a.png' }, { kind: 'file', value: 'b.md' }, { kind: 'image', value: 'c.jpg' }]);
  assert.deepEqual(attached.rest, ['p2p:ou_test', '--image', 'x'], 'after -- it is task text');
  assert.throws(() => parseFeishuFlags(['--image']), /--image needs a file path/);
  assert.throws(() => parseFeishuFlags(['--stdin', '--cancel-on-stdin']), /both read stdin/);
});

test('Feishu CLI streams framed replies and stops from stdin', { timeout: 20000 }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'feishu-cli-io-'));
  const project = path.join(dir, 'project');
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 8 }));
  await mkdir(project);
  await writeFile(path.join(dir, 'config.json'), JSON.stringify({
    sdk: { provider: 'openai-compatible' },
    gateway: { base_url: 'http://127.0.0.1:9/v1', api_key: 'test-key', timeout_ms: 15000, max_retries: 0 },
    model: { name: 'test-model', reasoning_enabled: false },
    context: { project_context_enabled: false, project_instructions_enabled: false, microcompact_enabled: false },
    memory: { enabled: false, background_review: { enabled: false } },
    sandbox: { enabled: false },
  }));
  const fixture = `
    globalThis.fetch = async (_url, { signal, body }) => {
      if (JSON.parse(body).stream === false) {
        return Response.json({ choices: [{ message: { content: 'title' } }] });
      }
      signal.throwIfAborted();
      process.send('model-started');
      return new Promise((resolve, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    };
  `;
  const child = spawn(process.execPath, [
    '--import', `data:text/javascript,${encodeURIComponent(fixture)}`, cli,
    'feishu', 'run', 'p2p:ou_test', '--output', 'ndjson', '--cancel-on-stdin', '--', 'wait for stop',
  ], { cwd: project, env: { ...process.env, CODEMINI_GLOBAL_DIR: dir }, stdio: ['pipe', 'pipe', 'pipe', 'ipc'] });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (text) => { stdout += text; });
  child.stderr.setEncoding('utf8').on('data', (text) => { stderr += text; });
  child.once('message', () => child.stdin.end('stop\n'));
  const [code, signal] = await once(child, 'close');
  assert.equal(signal, null, stderr);
  assert.equal(code, 130, stderr);
  const replies = stdout.trim().split('\n').map((line) => JSON.parse(line));
  assert.ok(replies.every((reply) => reply.type === 'reply'));
  assert.ok(replies.some((reply) => reply.text.includes('已停止当前任务')));
  assert.ok(replies.some((reply) => reply.text.includes('⏹ 已停止')));
});

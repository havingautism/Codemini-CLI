import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bin = path.join(root, 'bin', 'coder.js');

async function cli(t, args, config = null) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'feishu-cli-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 8 }));
  if (config) await fs.writeFile(path.join(dir, 'config.json'), JSON.stringify(config));
  const readConfig = () => fs.readFile(path.join(dir, 'config.json'), 'utf8');
  return new Promise((resolve) => {
    execFile(process.execPath, [bin, 'feishu', ...args], {
      cwd: dir,
      env: { ...process.env, CODEMINI_GLOBAL_DIR: dir, CODEMINI_GATEWAY_API_KEY: '' },
      timeout: 60000,
    }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr, readConfig }));
  });
}

async function walk(dir) {
  const out = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await walk(full));
    else out.push(full);
  }
  return out;
}

test('Codemini ships no Feishu SDK: nothing under src/ names @larksuiteoapi, nor does package.json', async () => {
  const offenders = [];
  for (const file of await walk(path.join(root, 'src'))) {
    if ((await fs.readFile(file, 'utf8')).includes('@larksuiteoapi')) offenders.push(path.relative(root, file));
  }
  assert.deepEqual(offenders, []);
  const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
  assert.equal(Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies }).some((name) => name.startsWith('@larksuiteoapi/')), false);
});

test('feishu serve and run --post are removed and exit 1', async (t) => {
  const serve = await cli(t, ['serve']);
  assert.equal(serve.code, 1);
  assert.match(serve.stderr, /codemini feishu serve 已移除/);
  const post = await cli(t, ['run', 'p2p:ou_x', '/status', '--post']);
  assert.equal(post.code, 1);
  assert.match(post.stderr, /--post 已移除/);
  assert.equal(post.stdout, '');
});

test('run names retired settings in one stderr line, keeps working, and leaves the config alone', async (t) => {
  const config = { feishu: { app_id: 'cli_0123456789abcdef', app_secret: 'plaintext-app-secret-value', insecure_tls: true, mode: 'code' } };
  const result = await cli(t, ['run', 'p2p:ou_x', '/status'], config);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /会话 key：`p2p:ou_x`/);
  const warnings = result.stderr.split('\n').filter((line) => line.includes('已不再使用'));
  assert.equal(warnings.length, 1, result.stderr);
  assert.match(warnings[0], /feishu\.app_id, feishu\.app_secret, feishu\.insecure_tls/);
  assert.doesNotMatch(result.stderr, /plaintext-app-secret-value/);
  assert.deepEqual(JSON.parse(await result.readConfig()), config, 'the config file is not rewritten');
  const clean = await cli(t, ['run', 'p2p:ou_x', '/help'], { feishu: { mode: 'code' } });
  assert.equal(clean.code, 0, clean.stderr);
  assert.doesNotMatch(clean.stderr, /已不再使用/);
});

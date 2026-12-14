import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bin = path.join(root, 'bin', 'coder.js');

const sse = (delta, finish = null) => `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const textOf = (content) => typeof content === 'string'
  ? content
  : (Array.isArray(content) ? content.filter((part) => part?.type === 'text').map((part) => part.text).join('\n') : '');
const imagesOf = (content) => Array.isArray(content) ? content.filter((part) => part?.type === 'image_url') : [];

// A local OpenAI-compatible gateway. "READ <path>" in the latest user turn
// makes it call the read tool once; everything else gets a short reply.
async function startGateway(t) {
  const requests = [];
  let callId = 0;
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    const turn = Array.isArray(body.tools) && body.tools.length > 0;
    if (turn) requests.push(body);
    const last = body.messages.at(-1);
    const match = last?.role === 'user' && /READ (\S+)/.exec(textOf(last.content));
    if (body.stream !== true) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: turn ? 'GATEWAY_OK' : 'Title' }, finish_reason: 'stop' }] }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(turn && match
      ? `${sse({ tool_calls: [{ index: 0, id: `call_${++callId}`, type: 'function', function: { name: 'read', arguments: JSON.stringify({ path: match[1] }) } }] })}${sse({}, 'tool_calls')}data: [DONE]\n\n`
      : `${sse({ content: 'GATEWAY_OK' })}${sse({}, 'stop')}data: [DONE]\n\n`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return { url: `http://127.0.0.1:${server.address().port}/v1`, requests };
}

async function setup(t, { model = 'qa-local', vision } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cli-attach-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 8 }));
  const project = path.join(dir, 'project');
  const inbox = path.join(dir, 'inbox');
  await fs.mkdir(project);
  await fs.mkdir(inbox);
  const gateway = await startGateway(t);
  await fs.writeFile(path.join(dir, 'config.json'), JSON.stringify({
    gateway: { base_url: gateway.url, api_key: 'local-test', max_retries: 0, timeout_ms: 20000 },
    sdk: { provider: 'openai-compatible' },
    model: { name: model, reasoning_enabled: false, ...(vision === undefined ? {} : { vision }) },
    context: { project_context_enabled: false, project_instructions_enabled: false, microcompact_enabled: false },
    execution: { mode: 'code', approval_mode: 'review' },
    sandbox: { enabled: false },
    memory: { enabled: false, background_review: { enabled: false } },
    ui: { language: 'en', reply_language: 'en' },
    feishu: { project_dir: project, mode: 'code', progress: false },
  }));
  const png = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#c33' } }).png().toBuffer();
  const jpg = await sharp({ create: { width: 2400, height: 1200, channels: 3, background: '#36c' } }).jpeg().toBuffer();
  await fs.writeFile(path.join(inbox, 'shot.png'), png);
  await fs.writeFile(path.join(inbox, 'photo.jpg'), jpg);
  await fs.writeFile(path.join(inbox, 'notes.md'), '# Notes\nUNIQUE_TEXT_ATTACHMENT 中文\n');
  await fs.writeFile(path.join(inbox, 'main.py'), 'print("UNIQUE_CODE_ATTACHMENT")\n');
  await fs.writeFile(path.join(inbox, 'fake.png'), 'definitely not a png');
  await fs.writeFile(path.join(inbox, 'blob.bin'), Buffer.from([0, 1, 2, 3, 255, 0, 7]));
  await fs.writeFile(path.join(project, 'shot.png'), png);
  await fs.writeFile(path.join(project, 'photo.jpg'), jpg);
  await fs.writeFile(path.join(project, 'notes.txt'), 'PLAIN_TEXT_FILE_BODY\n');
  const run = (args, { input } = {}) => new Promise((resolve) => {
    const child = execFile(process.execPath, [bin, ...args], {
      cwd: inbox,
      env: { ...process.env, CODEMINI_GLOBAL_DIR: dir, CODEMINI_GATEWAY_API_KEY: '' },
      timeout: 60000,
    }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
  return { dir, project, inbox, gateway, run };
}

const lastUser = (body) => [...body.messages].reverse().find((message) => message.role === 'user');

test('feishu run: several images and files reach the model like a Web upload, and persist for the next turn', { timeout: 90_000 }, async (t) => {
  const env = await setup(t);
  const first = await env.run(['feishu', 'run', 'p2p:ou_a', '--image', 'shot.png', '--image', 'photo.jpg', '--file', 'notes.md', '--file', 'main.py', '--', '看看这些']);
  assert.equal(first.code, 0, first.stderr);
  assert.match(first.stdout, /GATEWAY_OK/);
  const firstBody = env.gateway.requests.at(-1);
  const user = lastUser(firstBody);
  const images = imagesOf(user.content);
  assert.equal(images.length, 2);
  for (const image of images) assert.match(image.image_url.url, /^data:image\/webp;base64,/);
  const text = textOf(user.content);
  assert.match(text, /看看这些/);
  assert.match(text, /<uploaded_attachments>/);
  assert.match(text, /Attachment 1: shot\.png\nType: image \(image\/png\)/);
  assert.match(text, /Attachment 2: photo\.jpg\nType: image \(image\/jpeg\)/);
  assert.match(text, /UNIQUE_TEXT_ATTACHMENT 中文/);
  assert.match(text, /UNIQUE_CODE_ATTACHMENT/);
  // Copied into the session's upload dir, so the caller can delete its temp files.
  const paths = [...text.matchAll(/^Path: (.+)$/gm)].map((match) => match[1]);
  assert.equal(paths.length, 4);
  for (const stored of paths) {
    assert.ok(stored.startsWith(path.join(env.dir, 'web-ui-uploads')), stored);
    await fs.access(stored);
  }
  // Large images are downscaled the same way as Web uploads (max 1568 px).
  const big = Buffer.from(images[1].image_url.url.split(',')[1], 'base64');
  const meta = await sharp(big).metadata();
  assert.equal(Math.max(meta.width, meta.height), 1568);

  await fs.rm(path.join(env.inbox, 'shot.png'));
  const second = await env.run(['feishu', 'run', 'p2p:ou_a', '--', 'follow up']);
  assert.equal(second.code, 0, second.stderr);
  const secondBody = env.gateway.requests.at(-1);
  // The earlier user turn is replayed byte-for-byte (cache-stable prefix).
  const replayed = secondBody.messages.find((message) => message.role === 'user' && imagesOf(message.content).length);
  assert.deepEqual(replayed, user);
  assert.equal(typeof lastUser(secondBody).content, 'string', 'a text-only turn stays a plain string');

  const configPath = path.join(env.dir, 'config.json');
  const config = JSON.parse(await fs.readFile(configPath, 'utf8'));
  config.model.vision = false;
  await fs.writeFile(configPath, JSON.stringify(config));
  const third = await env.run(['feishu', 'run', 'p2p:ou_a', '--', 'text-only follow-up']);
  assert.equal(third.code, 0, third.stderr);
  const textOnlyBody = env.gateway.requests.at(-1);
  assert.equal(textOnlyBody.messages.some((message) => imagesOf(message.content).length), false);
  assert.ok(textOnlyBody.messages.filter((message) => message.role === 'user').every((message) => typeof message.content === 'string'));
  assert.ok(textOnlyBody.messages.some((message) => textOf(message.content).includes('UNIQUE_TEXT_ATTACHMENT')));
});

test('feishu run: --stdin task, attachments only, and text-only requests are unchanged', { timeout: 90_000 }, async (t) => {
  const env = await setup(t);
  const plain = await env.run(['feishu', 'run', 'p2p:ou_b', '--', 'just text']);
  assert.equal(plain.code, 0, plain.stderr);
  const plainUser = lastUser(env.gateway.requests.at(-1));
  assert.equal(typeof plainUser.content, 'string');
  assert.doesNotMatch(plainUser.content, /uploaded_attachments/);

  const piped = await env.run(['feishu', 'run', 'p2p:ou_c', '--stdin', '--file', 'notes.md'], { input: '从 stdin 来的任务\n第二行' });
  assert.equal(piped.code, 0, piped.stderr);
  const pipedText = textOf(lastUser(env.gateway.requests.at(-1)).content);
  assert.match(pipedText, /从 stdin 来的任务\n第二行/);
  assert.match(pipedText, /UNIQUE_TEXT_ATTACHMENT/);

  const only = await env.run(['feishu', 'run', 'p2p:ou_d', '--image', 'shot.png']);
  assert.equal(only.code, 0, only.stderr);
  assert.equal(imagesOf(lastUser(env.gateway.requests.at(-1)).content).length, 1);
});

test('feishu run and run: bad path, bad type, oversize and data URLs exit 1 before any request', { timeout: 90_000 }, async (t) => {
  const env = await setup(t);
  await fs.writeFile(path.join(env.inbox, 'huge.png'), Buffer.alloc(20 * 1024 * 1024 + 1));
  const cases = [
    [['--image', 'missing.png'], /--image missing\.png: file not found/],
    [['--image', 'fake.png'], /Invalid image attachment/],
    [['--image', 'notes.md'], /not an image/],
    [['--file', 'blob.bin'], /Unsupported attachment type/],
    [['--file', 'huge.png'], /too large\. Maximum size is 20 MB/],
    [['--image', 'data:image/png;base64,AAAA'], /not a data URL/],
  ];
  for (const [flags, pattern] of cases) {
    for (const prefix of [['feishu', 'run', 'p2p:ou_e'], ['run']]) {
      const result = await env.run([...prefix, ...flags, '--', 'task']);
      assert.equal(result.code, 1, `${prefix.join(' ')} ${flags.join(' ')}: ${result.stderr}`);
      assert.match(result.stderr, pattern);
      assert.equal(result.stdout, '');
    }
  }
  const tooMany = await env.run(['feishu', 'run', 'p2p:ou_e', ...Array.from({ length: 9 }, () => ['--file', 'notes.md']).flat(), '--', 'x']);
  assert.equal(tooMany.code, 1);
  assert.match(tooMany.stderr, /Maximum 8/);
  assert.equal(env.gateway.requests.length, 0);
});

test('a non-vision model gets image paths only, with a stderr notice instead of a silent drop', { timeout: 90_000 }, async (t) => {
  const env = await setup(t, { model: 'text-only-model', vision: false });
  const result = await env.run(['feishu', 'run', 'p2p:ou_f', '--image', 'shot.png', '--file', 'notes.md', '--', 'what is this']);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stderr, /text-only-model 不支持看图，1 张图片只以文件路径交给模型/);
  const user = lastUser(env.gateway.requests.at(-1));
  assert.equal(imagesOf(user.content).length, 0);
  const text = textOf(user.content);
  assert.match(text, /Attachment 1: shot\.png/);
  assert.match(text, /cannot view images/);
  assert.match(text, /UNIQUE_TEXT_ATTACHMENT/);

  const plain = await env.run(['run', '--image', 'shot.png', 'what is this']);
  assert.equal(plain.code, 0, plain.stderr);
  assert.match(plain.stderr, /cannot view images; 1 image\(s\) passed as file paths only/);
  assert.equal(imagesOf(lastUser(env.gateway.requests.at(-1)).content).length, 0);
});

test('codemini run: images and files go through the same path, read in place', { timeout: 60_000 }, async (t) => {
  const env = await setup(t);
  const result = await env.run(['run', '--image', 'shot.png', '--file', 'notes.md', 'describe']);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /GATEWAY_OK/);
  const user = lastUser(env.gateway.requests.at(-1));
  assert.equal(imagesOf(user.content).length, 1);
  const text = textOf(user.content);
  assert.match(text, /^describe/);
  assert.match(text, new RegExp(`Path: ${path.join(env.inbox, 'shot.png').replace(/[.\\]/g, '\\$&')}`));
  assert.match(text, /UNIQUE_TEXT_ATTACHMENT/);
});

test('read on png and jpg sends the image after the tool results; text reads are unchanged', { timeout: 120_000 }, async (t) => {
  const env = await setup(t);
  for (const file of ['shot.png', 'photo.jpg']) {
    const result = await env.run(['feishu', 'run', `p2p:ou_read_${file}`, '--', `READ ${file}`]);
    assert.equal(result.code, 0, result.stderr);
    const body = env.gateway.requests.at(-1);
    const toolIndex = body.messages.findIndex((message) => message.role === 'tool');
    assert.ok(toolIndex > 0, JSON.stringify(body.messages.map((message) => message.role)));
    const tool = body.messages[toolIndex];
    assert.equal(typeof tool.content, 'string');
    assert.match(tool.content, new RegExp(`Image attached after the tool results: ${file.replace('.', '\\.')}`));
    assert.doesNotMatch(tool.content, /base64/);
    const lifted = body.messages[toolIndex + 1];
    assert.equal(lifted.role, 'user');
    assert.equal(imagesOf(lifted.content).length, 1);
    assert.match(textOf(lifted.content), new RegExp(`Images returned by tool calls: ${tool.tool_call_id}`));
    assert.equal(body.messages.length, toolIndex + 2, 'nothing reordered: the image message is last');
  }
  // Persisted: the next turn replays the same tool message, image message
  // and tool_calls, byte-for-byte (UI fields such as durationMs stay off the wire).
  const before = env.gateway.requests.at(-1).messages.slice(1);
  const calls = before.find((message) => message.tool_calls)?.tool_calls || [];
  assert.ok(calls.length);
  for (const call of calls) {
    assert.deepEqual(Object.keys(call).sort(), ['function', 'id', 'type']);
    assert.deepEqual(Object.keys(call.function).sort(), ['arguments', 'name']);
  }
  const next = await env.run(['feishu', 'run', 'p2p:ou_read_photo.jpg', '--', 'thanks']);
  assert.equal(next.code, 0, next.stderr);
  const after = env.gateway.requests.at(-1).messages.slice(1);
  assert.deepEqual(after.slice(0, before.length), before);
  assert.equal(JSON.stringify(after.slice(0, before.length)), JSON.stringify(before));

  const text = await env.run(['feishu', 'run', 'p2p:ou_read_txt', '--', 'READ notes.txt']);
  assert.equal(text.code, 0, text.stderr);
  const body = env.gateway.requests.at(-1);
  const toolIndex = body.messages.findIndex((message) => message.role === 'tool');
  assert.match(body.messages[toolIndex].content, /PLAIN_TEXT_FILE_BODY/);
  assert.equal(body.messages.length, toolIndex + 1, 'no extra message for a text read');
});

test('read of an image on a non-vision model returns a clear text result and no image', { timeout: 60_000 }, async (t) => {
  const env = await setup(t, { model: 'text-only-model', vision: false });
  const result = await env.run(['feishu', 'run', 'p2p:ou_blind', '--', 'READ shot.png']);
  assert.equal(result.code, 0, result.stderr);
  const body = env.gateway.requests.at(-1);
  const toolIndex = body.messages.findIndex((message) => message.role === 'tool');
  assert.match(body.messages[toolIndex].content, /Image not shown: the current model \(text-only-model\) cannot view images\. File: shot\.png \(image\/png, 64x48/);
  assert.equal(body.messages.length, toolIndex + 1);
  assert.equal(body.messages.some((message) => imagesOf(message.content).length), false);
});

test('read on an image can return metadata without image content', async (t) => {
  const env = await setup(t);
  const { getBuiltinTools } = await import('../src/core/tools.js');
  const tools = getBuiltinTools({ workspaceRoot: env.project, config: { context: {}, execution: {}, runtime: {} } });
  t.after(() => tools.dispose());
  for (const flags of [{ metadata_only: true }, { include_content: false }]) {
    const result = await tools.handlers.read({ path: 'shot.png', ...flags });
    assert.equal(result.phase, 'metadata');
    assert.ok(result.size_bytes > 0);
    assert.equal(result.model_images, undefined);
  }
});

test('run, chat and Feishu honor model profiles, including the CLI fast role and vision settings', { timeout: 90_000 }, async t => {
  const env = await setup(t);
  const file = path.join(env.dir, 'config.json');
  const config = JSON.parse(await fs.readFile(file, 'utf8'));
  config.model_profiles = {
    enabled: true,
    profiles: [
      { id: 'code', name: 'Coding', model: 'Qwen3.8-main', reasoning: 'auto', vision: false },
      { id: 'fast', name: 'Quick', model: 'Qwen3.8-fast', reasoning: 'off', vision: true },
    ],
    assignments: { main: 'code', background: 'fast' },
  };
  await fs.writeFile(file, JSON.stringify(config));
  for (const args of [
    ['run', '--image', 'shot.png', 'Describe'],
    ['chat', '--plain', 'Hello'],
    ['feishu', 'run', 'p2p:ou_profiles', '--image', 'shot.png', '--', 'Describe'],
    ['run', '--lite', '--image', 'shot.png', 'Describe'],
  ]) {
    const before = env.gateway.requests.length;
    const result = await env.run(args);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(env.gateway.requests.length, before + 1);
    const body = env.gateway.requests.at(-1);
    const fast = args.includes('--lite');
    assert.equal(body.model, fast ? 'Qwen3.8-fast' : 'Qwen3.8-main');
    assert.equal(body.enable_thinking, fast ? false : undefined);
    assert.equal(imagesOf(lastUser(body).content).length, fast ? 1 : 0);
  }
});

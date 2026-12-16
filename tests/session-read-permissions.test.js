import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runAgentLoop } from '../src/core/agent-loop.js';
import { getSessionsDir, getUploadsDir } from '../src/core/paths.js';
import { resolveToolPermission } from '../src/core/permission/index.js';
import { withSandboxSession } from '../src/core/sandbox-policy.js';
import { createToolResultStore } from '../src/core/tool-result-store.js';
import { getBuiltinTools } from '../src/core/tools.js';

const sessionId = 'session-a';

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-session-read-'));
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  process.env.CODEMINI_GLOBAL_DIR = path.join(dir, 'app');
  t.after(async () => {
    if (previous === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 4 });
  });
  const workspaceRoot = path.join(dir, 'project');
  const resultDir = path.join(getSessionsDir(), sessionId);
  const uploadDir = path.join(getUploadsDir(), sessionId);
  const output = path.join(resultDir, 'tool-results', 'call_one.txt');
  const upload = path.join(uploadDir, 'fixture-附件.txt');
  await fs.mkdir(workspaceRoot);
  await fs.mkdir(uploadDir, { recursive: true });
  await fs.writeFile(upload, 'uploaded text');
  const store = createToolResultStore({ resultDir });
  await store.storeResultIfNeeded('call_one', 'x'.repeat(7000), 'stored text');
  return { workspaceRoot, output, upload, resultDir };
}

test('current tool output and upload reach read without a model or human review', async (t) => {
  const { workspaceRoot, output, upload } = await fixture(t);
  for (const approvalMode of ['auto', 'review', 'full_access']) {
    const config = { sandbox: { enabled: false }, execution: { approval_mode: approvalMode }, memory: { enabled: false } };
    const tools = getBuiltinTools({ workspaceRoot, sessionId, config });
    const reviews = [];
    let first = true;
    try {
      const result = await runAgentLoop({
        workspaceRoot, sessionId, config, approvalMode, model: 'fixture', skipAnalysisNudge: true,
        toolDefinitions: tools.definitions, toolHandlers: tools.handlers, toolFormatters: tools.formatters,
        requestCompletion: async () => {
          if (!first) return { text: 'Done' };
          first = false;
          return { toolCalls: [output, upload].map((file, index) => ({
            id: `read-${index}`, name: 'read', arguments: JSON.stringify({ path: file }),
          })) };
        },
        requestToolApproval: async () => { reviews.push('human'); return { approved: false }; },
        evaluateCommand: async () => { reviews.push('model'); return { recommendation: 'deny' }; },
      });
      assert.deepEqual(reviews, [], approvalMode);
      const messages = result.messages.filter(message => message.role === 'tool');
      assert.match(messages[0].content, /stored text/);
      assert.match(messages[1].content, /uploaded text/);
    } finally {
      await tools.dispose();
    }
  }
});

test('session reads preserve explicit rules and never grant writes or access to another session', async (t) => {
  const { workspaceRoot, output, upload, resultDir } = await fixture(t);
  const check = (file, config = withSandboxSession({}, sessionId), toolName = 'read') =>
    resolveToolPermission({ workspaceRoot, config, toolName, args: { path: file } }).effect;
  for (const file of [output, upload]) {
    assert.equal(check(file), 'allow');
    assert.equal(check(file, { sessionId }), 'ask');
    assert.equal(check(file, withSandboxSession({}, 'session-b')), 'ask');
    for (const action of ['read', 'external_directory']) {
      for (const effect of ['ask', 'deny']) {
        const permission = { read: 'allow', [action]: effect };
        assert.equal(check(file, withSandboxSession({ permission }, sessionId)), effect);
      }
    }
    const config = withSandboxSession({ permission: { edit: 'allow', delete: 'allow' } }, sessionId);
    for (const tool of ['write', 'edit', 'delete']) assert.equal(check(file, config, tool), 'ask');
  }
  const sibling = path.join(resultDir, 'private.txt');
  await fs.writeFile(sibling, 'unrelated');
  assert.equal(check(sibling), 'ask');
  assert.equal(check(path.dirname(output)), 'ask');
  const other = path.join(getSessionsDir(), 'session-b', 'tool-results');
  await fs.mkdir(other, { recursive: true });
  await fs.writeFile(path.join(other, 'call_one.txt'), 'other session');
  await fs.rename(path.dirname(output), path.join(resultDir, 'previous'));
  await fs.symlink(other, path.dirname(output), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(check(output), 'ask');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  beginGitOplogCapture,
  captureGitOplogChanges,
  createGitOplogChangeTracker,
  listGitOplogChanges,
  readGitOplogPatch,
  undoGitOplogChange
} from '../src/core/git-oplog-change-tracker.js';
import { closeSqliteDatabasesForTests } from '../src/core/sqlite-database.js';
import { getBuiltinTools } from '../src/core/tools.js';
import { createNonGitBackupManager } from '../src/core/non-git-backup.js';
import { runAgentLoop } from '../src/core/agent-loop.js';
import { __setSandboxProbeTestHooks } from '../src/core/sandbox-probe.js';

test('non-git file checkpoints use the Web UI change-set contract and undo safely', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-non-git-checkpoint-'));
  const filePath = path.join(root, 'note.txt');
  t.after(async () => {
    closeSqliteDatabasesForTests();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  await fs.writeFile(filePath, 'before\n', 'utf8');
  const tracker = await createGitOplogChangeTracker({ workspaceRoot: root, sessionId: 'session-1' });
  assert.equal(tracker.mode, 'file-oplog');

  const capture = await beginGitOplogCapture(tracker, {
    toolName: 'edit',
    args: { path: 'note.txt' }
  });
  await fs.writeFile(filePath, 'after\n', 'utf8');
  const changes = await captureGitOplogChanges(tracker, capture, {
    toolName: 'edit',
    toolCallId: 'tool-1',
    args: { path: 'note.txt' }
  });

  assert.equal(changes.length, 1);
  assert.equal(changes[0].path, 'note.txt');
  assert.match(changes[0].changeSetId, /^op-/);
  assert.equal((await listGitOplogChanges(tracker)).length, 1);
  assert.match(await readGitOplogPatch(tracker, changes[0].changeSetId), /\+after/);

  await fs.writeFile(filePath, 'newer manual edit\n', 'utf8');
  await assert.rejects(
    undoGitOplogChange(tracker, changes[0].changeSetId),
    /newer edits conflict/
  );
  assert.equal(await fs.readFile(filePath, 'utf8'), 'newer manual edit\n');

  await fs.writeFile(filePath, 'after\n', 'utf8');
  assert.equal((await undoGitOplogChange(tracker, changes[0].changeSetId)).ok, true);
  assert.equal(await fs.readFile(filePath, 'utf8'), 'before\n');

  const createdCapture = await beginGitOplogCapture(tracker, {
    toolName: 'create',
    args: { path: 'created.txt' }
  });
  const createdPath = path.join(root, 'created.txt');
  await fs.writeFile(createdPath, 'created\n', 'utf8');
  const [createdChange] = await captureGitOplogChanges(tracker, createdCapture, {
    toolName: 'create',
    args: { path: 'created.txt' }
  });
  assert.equal(createdChange.action, 'create');
  await undoGitOplogChange(tracker, createdChange.changeSetId);
  await assert.rejects(fs.stat(createdPath), { code: 'ENOENT' });

  const deletedCapture = await beginGitOplogCapture(tracker, {
    toolName: 'delete',
    args: { path: 'note.txt' }
  });
  await fs.rm(filePath);
  const [deletedChange] = await captureGitOplogChanges(tracker, deletedCapture, {
    toolName: 'delete',
    args: { path: 'note.txt' }
  });
  assert.equal(deletedChange.action, 'delete');
  await undoGitOplogChange(tracker, deletedChange.changeSetId);
  assert.equal(await fs.readFile(filePath, 'utf8'), 'before\n');
});

test('undo rejects a later edit even when the reverse patch would apply cleanly', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-oplog-hash-'));
  const filePath = path.join(root, 'note.txt');
  t.after(async () => {
    closeSqliteDatabasesForTests();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const before = ['before', ...Array.from({ length: 18 }, (_, index) => `stable-${index}`), 'tail'].join('\n') + '\n';
  const after = before.replace('before', 'after');
  await fs.writeFile(filePath, before, 'utf8');
  const tracker = await createGitOplogChangeTracker({ workspaceRoot: root, sessionId: 'session-hash' });
  const capture = await beginGitOplogCapture(tracker, { toolName: 'edit', args: { path: 'note.txt' } });
  await fs.writeFile(filePath, after, 'utf8');
  const [change] = await captureGitOplogChanges(tracker, capture, {
    toolName: 'edit',
    toolCallId: 'tool-hash',
    args: { path: 'note.txt' }
  });

  const manuallyEdited = after.replace('tail', 'manual tail');
  await fs.writeFile(filePath, manuallyEdited, 'utf8');
  await assert.rejects(undoGitOplogChange(tracker, change.changeSetId), /newer edits conflict/);
  assert.equal(await fs.readFile(filePath, 'utf8'), manuallyEdited);
});
test('non-git mutations stop before writing when the backup checkpoint fails', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-non-git-backup-failure-'));
  const tools = getBuiltinTools({
    workspaceRoot: root,
    sessionId: 'session-2',
    config: {
      context: { read_file_default_lines: 120, read_file_max_chars: 12000 },
      runtime: {},
      tools: {}
    },
    backupManager: {
      backupOnce: async () => ({ ok: false, reason: 'disk-full' })
    }
  });
  t.after(async () => {
    await tools.dispose();
    closeSqliteDatabasesForTests();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  await assert.rejects(
    tools.handlers.write({ path: 'blocked.txt', content: 'must not be written' }),
    /non-Git checkpoint failed: disk-full/
  );
  await assert.rejects(fs.stat(path.join(root, 'blocked.txt')), { code: 'ENOENT' });
});

test('sandboxed delete reports a non-Git workspace change without either backup', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-sandbox-delete-'));
  // auto still asks for delete under the OpenCode permission model; this test
  // is about non-Git checkpoint skipping, so grant delete explicitly.
  const config = {
    sandbox: { enabled: true, mode: 'workspace-write' },
    memory: { enabled: false },
    permission: { delete: 'allow' },
  };
  const tracker = await createGitOplogChangeTracker({ workspaceRoot: root, sessionId: 'sandbox-delete' });
  assert.equal(tracker.mode, 'file-oplog');
  __setSandboxProbeTestHooks({ osConfineReady: () => true });
  const backupManager = {
    backupOnce: async () => assert.fail('workspace delete should skip the non-Git checkpoint'),
  };
  const tools = getBuiltinTools({ workspaceRoot: root, config, backupManager });
  t.after(async () => {
    __setSandboxProbeTestHooks(null);
    await tools.dispose();
    closeSqliteDatabasesForTests();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const target = path.join(root, 'note.txt');
  await fs.writeFile(target, 'delete me\n');
  let completions = 0;
  const events = [];
  await runAgentLoop({
    systemPrompt: 'test', userPrompt: 'test', model: 'test-model', config,
    workspaceRoot: root, approvalMode: 'auto', skipAnalysisNudge: true,
    toolHandlers: tools.handlers,
    changeTracker: {
      begin: (meta) => beginGitOplogCapture(tracker, meta),
      capture: (scope, meta) => captureGitOplogChanges(tracker, scope, meta),
    },
    requestCompletion: async () => completions++ ? { text: 'done' } : {
      toolCalls: [{ id: 'delete-test', name: 'delete', arguments: JSON.stringify({ path: 'note.txt', file_path: 'note.txt' }) }],
    },
    onEvent: (event) => events.push(event),
  });
  await assert.rejects(fs.stat(target), { code: 'ENOENT' });
  assert.deepEqual(await fs.readdir(tracker.patchesDir), []);
  assert.deepEqual(await fs.readdir(tracker.opsDir), []);
  const event = events.find((item) => item.type === 'tool:end' && item.name === 'delete');
  assert.equal(event.fileChange.path, 'note.txt');
  assert.equal(event.fileChange.action, 'delete');
  assert.equal(event.fileChange.changeSetId, '');
});

test('non-Git checkpoints accept workspace-absolute paths for direct writes', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-non-git-absolute-'));
  const backupManager = await createNonGitBackupManager({ workspaceRoot: root, sessionId: 'absolute-write' });
  const tools = getBuiltinTools({
    workspaceRoot: root,
    sessionId: 'absolute-write',
    platform: 'win32',
    config: { sandbox: { enabled: false } },
    backupManager,
  });
  t.after(async () => {
    await tools.dispose();
    closeSqliteDatabasesForTests();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const direct = path.join(root, 'direct.txt');
  await fs.writeFile(direct, 'original', 'utf8');
  await tools.handlers.read({ path: direct });
  await tools.handlers.write({ path: direct, content: 'updated' });
  assert.equal(await fs.readFile(direct, 'utf8'), 'updated');
  const original = await backupManager.backupOnce('direct.txt');
  assert.equal(original.reused, true);
  assert.equal(await fs.readFile(original.backupPath, 'utf8'), 'original');

  const created = path.join(root, 'created.txt');
  await tools.handlers.write({ path: created, content: 'created' });
  assert.equal(await fs.readFile(created, 'utf8'), 'created');
  assert.equal((await backupManager.backupOnce('created.txt')).existed, false);

  const outside = path.join(root, '..', 'outside.txt');
  assert.deepEqual(await backupManager.backupOnce(outside), { ok: false, reason: 'outside-workspace' });
});

test('delete removes empty and populated folders and checkpoints their contents', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-delete-folders-'));
  const backupManager = await createNonGitBackupManager({ workspaceRoot: root, sessionId: 'directories' });
  const config = { sandbox: { enabled: false } };
  const tools = getBuiltinTools({ workspaceRoot: root, config, backupManager });
  const restricted = getBuiltinTools({
    workspaceRoot: root, backupManager,
    config: { ...config, permission: { delete: { '*': 'allow', 'populated/nested/note.txt': 'deny' } } },
  });
  t.after(async () => {
    await tools.dispose();
    await restricted.dispose();
    closeSqliteDatabasesForTests();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  });
  const empty = path.join(root, 'empty');
  const populated = path.join(root, 'populated');
  const nested = path.join(populated, 'nested');
  const note = path.join(nested, 'note.txt');
  await fs.mkdir(empty);
  await fs.mkdir(nested, { recursive: true });
  await fs.writeFile(note, 'keep this backup\n');
  await assert.rejects(restricted.handlers.delete({ file_path: 'populated' }), /delete permission denied/);
  assert.equal(await fs.readFile(note, 'utf8'), 'keep this backup\n');

  assert.equal((await tools.handlers.delete.prepareApproval({ file_path: 'empty' })).type, 'directory');
  const emptyResult = await tools.handlers.delete({ file_path: 'empty' });
  assert.equal(emptyResult.deleted, true);
  assert.equal((await fs.stat(emptyResult.backupPath)).isDirectory(), true);
  await assert.rejects(fs.stat(empty), { code: 'ENOENT' });

  const tracker = await createGitOplogChangeTracker({ workspaceRoot: root, sessionId: 'directory-oplog' });
  const capture = await beginGitOplogCapture(tracker, { toolName: 'delete', args: { path: 'populated' } });
  const result = await tools.handlers.delete({ file_path: 'populated' });
  assert.equal(result.type, 'directory');
  assert.equal(result.deleted, true);
  await assert.rejects(fs.stat(populated), { code: 'ENOENT' });
  assert.equal(await fs.readFile(path.join(result.backupPath, 'nested', 'note.txt'), 'utf8'), 'keep this backup\n');
  const [change] = await captureGitOplogChanges(tracker, capture, { toolName: 'delete' });
  assert.equal(change.path, 'populated/nested/note.txt');
  assert.equal(change.action, 'delete');
  assert.equal((await undoGitOplogChange(tracker, change.changeSetId)).ok, true);
  assert.equal(await fs.readFile(note, 'utf8'), 'keep this backup\n');

  await assert.rejects(tools.handlers.delete({ file_path: '.' }), /workspace root/);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  listWorkspaceChildren,
  normalizeWorkspaceRelativePath,
  previewWorkspaceFile,
  resolveWorkspacePath,
  WORKSPACE_PREVIEW_MAX_BYTES,
} from '../codemini-web/lib/workspace-files.js';

async function withTempDir(fn) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-workspace-'));
  try {
    return await fn(root);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

test('resolveWorkspacePath rejects path escape', async () => {
  await withTempDir(async (root) => {
    await assert.rejects(
      () => resolveWorkspacePath(root, '../outside'),
      /outside the current project/i,
    );
  });
});

test('listWorkspaceChildren skips INDEX_SKIP_DIRS and sorts dirs first', async () => {
  await withTempDir(async (root) => {
    await fs.mkdir(path.join(root, 'src'));
    await fs.mkdir(path.join(root, 'node_modules'));
    await fs.mkdir(path.join(root, '.git'));
    await fs.writeFile(path.join(root, 'README.md'), '# hi\n');
    await fs.writeFile(path.join(root, 'a.txt'), 'a\n');
    await fs.writeFile(path.join(root, 'node_modules', 'pkg.js'), 'x');

    const result = await listWorkspaceChildren(root, '');
    assert.equal(result.path, '');
    const names = result.entries.map((entry) => entry.name);
    assert.deepEqual(names, ['src', 'a.txt', 'README.md']);
    assert.equal(result.entries[0].type, 'directory');
    assert.deepEqual(result.entries[0].children, []);
    assert.equal(result.entries.find((entry) => entry.name === 'a.txt')?.type, 'file');
  });
});

test('listWorkspaceChildren lists nested relative path', async () => {
  await withTempDir(async (root) => {
    await fs.mkdir(path.join(root, 'src', 'lib'), { recursive: true });
    await fs.writeFile(path.join(root, 'src', 'lib', 'util.js'), 'export {}\n');
    const result = await listWorkspaceChildren(root, 'src');
    assert.equal(result.path, 'src');
    assert.equal(result.entries.length, 1);
    assert.equal(result.entries[0].path, 'src/lib');
    assert.equal(result.entries[0].type, 'directory');
  });
});

test('previewWorkspaceFile returns truncated text for large files', async () => {
  await withTempDir(async (root) => {
    const payload = `${'x'.repeat(WORKSPACE_PREVIEW_MAX_BYTES + 50)}\n`;
    await fs.writeFile(path.join(root, 'big.txt'), payload);
    const preview = await previewWorkspaceFile(root, 'big.txt');
    assert.equal(preview.kind, 'text');
    assert.equal(preview.truncated, true);
    assert.ok(preview.content.length <= WORKSPACE_PREVIEW_MAX_BYTES);
  });
});

test('previewWorkspaceFile rejects escape and unsupported types', async () => {
  await withTempDir(async (root) => {
    await fs.writeFile(path.join(root, 'photo.bin'), Buffer.from([0, 1, 2, 3, 0, 9]));
    await assert.rejects(
      () => previewWorkspaceFile(root, '../secret'),
      /outside the current project/i,
    );
    const unsupported = await previewWorkspaceFile(root, 'photo.bin');
    assert.equal(unsupported.kind, 'unsupported');
  });
});

test('previewWorkspaceFile returns image kind for common image extensions', async () => {
  await withTempDir(async (root) => {
    await fs.writeFile(path.join(root, 'shot.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    const preview = await previewWorkspaceFile(root, 'shot.jpg');
    assert.equal(preview.kind, 'image');
    assert.equal(preview.path, 'shot.jpg');
  });
});

test('workspace paths with Windows separators resolve to the same file (D:\\lmt-batch\\src\\index.js style)', async () => {
  assert.equal(normalizeWorkspaceRelativePath('src\\index.js'), 'src/index.js');
  assert.equal(normalizeWorkspaceRelativePath('.\\src\\index.js'), 'src/index.js');
  assert.equal(normalizeWorkspaceRelativePath('src\\nested\\'), 'src/nested');
  assert.equal(normalizeWorkspaceRelativePath('D:\\lmt-batch\\src\\index.js'), 'D:/lmt-batch/src/index.js');
  await withTempDir(async (root) => {
    await fs.mkdir(path.join(root, 'src', 'nested'), { recursive: true });
    await fs.writeFile(path.join(root, 'src', 'nested', 'index.js'), 'console.log(1);\n');
    const listed = await listWorkspaceChildren(root, 'src\\nested');
    assert.deepEqual(listed.entries.map((entry) => entry.path), ['src/nested/index.js']);
    // The tree hands out POSIX ids on every platform; the preview route accepts them
    // and also tolerates backslash input.
    const viaId = await previewWorkspaceFile(root, listed.entries[0].path);
    const viaBackslash = await previewWorkspaceFile(root, 'src\\nested\\index.js');
    assert.equal(viaId.kind, 'text');
    assert.equal(viaId.path, 'src/nested/index.js');
    assert.equal(viaBackslash.path, 'src/nested/index.js');
    assert.equal(viaBackslash.content, 'console.log(1);\n');
    await assert.rejects(
      () => previewWorkspaceFile(root, 'src\\..\\..\\outside.js'),
      /outside the current project/i,
    );
  });
});

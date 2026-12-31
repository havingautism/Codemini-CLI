import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execa } from 'execa';
import { readGitDiffData } from '../codemini-web/lib/git-status.js';
import { readGitWorkspace, performGitAction } from '../codemini-web/lib/git-actions.js';
import { commitContext, generateCommitMessage } from '../codemini-web/lib/git-commit-message.js';
import { filePatch, preferredBase } from '../codemini-web/client/src/lib/git-review.js';

async function fixture(t) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-review-'));
  t.after(() => fs.rm(cwd, { recursive: true, force: true, maxRetries: 5 }));
  const git = (...args) => execa('git', args, { cwd });
  await git('init', '-b', 'main');
  await git('config', 'user.email', 'review@example.com');
  await git('config', 'user.name', 'Test');
  return { cwd, git, write: (name, data) => fs.writeFile(path.join(cwd, name), data) };
}

test('commit subjects use only staged content and the configured background model without changing Git', async t => {
  const { cwd, git, write } = await fixture(t);
  const config = { model: { name: 'main', fast_name: 'lite', fast_timeout_ms: 17500 }, ui: { reply_language: 'en' } };
  await write('settings.js', 'const limit = 4;\n');
  await write('.env.local', 'do-not-send-this\n');
  await git('add', '.');
  await write('settings.js', 'const limit = 8;\n');
  await write('local.txt', 'untracked\n');
  const { stagedVersion } = await readGitWorkspace(cwd);
  const message = await generateCommitMessage(cwd, { stagedVersion, config }, async request => {
    assert.equal(request.model, 'lite');
    assert.equal(request.timeoutMs, 17500);
    assert.deepEqual(request.tools, []);
    assert.match(request.messages[0].content, /English/);
    assert.match(request.messages[1].content, /limit = 4/);
    assert.doesNotMatch(request.messages[1].content, /limit = 8|do-not-send-this|local\.txt/);
    await write('local.txt', 'another unstaged edit\n');
    return { text: '<think>hidden</think>\n"Set token refresh retry limit to four"\n\nbody' };
  });
  assert.equal(message, 'Set token refresh retry limit to four');
  assert.equal((await git('show', ':settings.js')).stdout, 'const limit = 4;');
  await assert.rejects(git('rev-parse', '--verify', 'HEAD'));
  await assert.rejects(generateCommitMessage(cwd, { stagedVersion, config }, async () => {
    await git('add', 'settings.js');
    return { text: 'Stale message' };
  }), { code: 'GIT_STALE' });
  await assert.rejects(generateCommitMessage(cwd, { stagedVersion, config }, assert.fail), { code: 'GIT_STALE' });
});

test('commit context redacts credentials, limits large patches and keeps later file names', () => {
  const context = commitContext([
    { status: 'M', path: 'client.ts', patch: 'diff --git a/client.ts b/client.ts\n@@ -1 +1 @@\n+api_key="private-value"\n+' + 'a'.repeat(50000) },
    { status: 'R', path: 'new.ts', oldPath: 'old.ts', patch: '' },
    { status: 'A', path: 'src/key.pem', patch: '\n@@ -0 +1 @@\n+key-data' },
  ]);
  assert.doesNotMatch(context, /private-value|key-data/);
  assert.match(context, /old\.ts → new\.ts/);
  assert.ok(context.length < 17000);
});

test('compare starts at the common ancestor, isolates committed work and optionally includes drafts', async t => {
  const { cwd, git, write } = await fixture(t);
  await write('逻辑 1.js', 'first\n');
  await git('add', '.');
  await git('commit', '-m', 'base');
  await git('branch', 'topic');
  await write('base-only.js', 'only\n');
  await git('add', '.');
  await git('commit', '-m', 'advance main');
  await git('checkout', 'topic');
  await write('逻辑 1.js', 'second\nthird\n');
  await git('commit', '-am', 'feature');
  const clean = await readGitDiffData(cwd);
  assert.deepEqual(clean.files, []);
  assert.equal(preferredBase(clean), 'main');
  await write('逻辑 1.js', 'draft\n');
  await write('extra.js', 'extra\n');
  await git('add', 'extra.js');
  await write('new.ts', 'new\n');
  const committed = await readGitDiffData(cwd, { base: 'main' });
  assert.deepEqual(committed.files.map(file => file.path), ['逻辑 1.js']);
  assert.equal(committed.linesAdded, 2);
  assert.equal(committed.linesRemoved, 1);
  assert.match(filePatch(committed, '逻辑 1.js'), /\+third/);
  const all = await readGitDiffData(cwd, { base: 'main', includeWorking: true });
  assert.equal(all.files.length, 3);
  assert.match(filePatch(all, '逻辑 1.js'), /\+draft/);
  assert.match(filePatch(all, 'extra.js'), /\+extra/);
  assert.match(filePatch(all, 'new.ts'), /\+new/);
  assert.equal(all.linesAdded, 3);
  const working = await readGitDiffData(cwd);
  assert.equal(working.files.find(file => file.path === 'extra.js').staged, true);
  assert.equal(working.files.find(file => file.path === 'new.ts').status, '?');
  assert.equal(working.linesRemoved, 2);
  await assert.rejects(readGitDiffData(cwd, { base: '--help' }), { statusCode: 400 });
  await assert.rejects(readGitDiffData(cwd, { base: 'main~1' }), { statusCode: 400 });
});

test('new repositories, renamed paths, binary changes and deleted files keep their own patch', async t => {
  const { cwd, git, write } = await fixture(t);
  await write('a.txt', 'before\n');
  await write('remove.txt', 'delete\n');
  await git('add', '.');
  const unborn = await readGitDiffData(cwd);
  assert.equal(unborn.files.length, 2);
  await git('commit', '-m', 'base');
  await git('mv', 'a.txt', '改名.txt');
  await git('rm', 'remove.txt');
  await write('sample.bin', Buffer.from([0, 1, 2, 3]));
  const data = await readGitDiffData(cwd);
  assert.match(filePatch(data, '改名.txt'), /rename to/);
  assert.match(filePatch(data, 'sample.bin'), /Binary files/);
  assert.match(filePatch(data, 'remove.txt'), /-delete/);
  assert.equal(data.linesRemoved, 1);
});

async function action(cwd, action, args = {}) {
  const { version } = await readGitWorkspace(cwd);
  return performGitAction(cwd, { version, action, ...args });
}

test('two linked worktrees isolate snapshots, index, branch and partial commits', async t => {
  const { cwd, git, write } = await fixture(t);
  await write('same.js', 'base\n');
  await git('add', '.');
  await git('commit', '-m', 'base');
  const other = path.join(cwd, '.codemini', 'worktrees', 'topic');
  await git('worktree', 'add', '-b', 'topic', other);
  await write('same.js', 'main pending\n');
  await fs.writeFile(path.join(other, 'same.js'), 'topic staged\n');
  const main = await readGitWorkspace(cwd);
  await assert.rejects(performGitAction(other, { version: main.version, action: 'stageAll' }), { code: 'GIT_STALE' });
  await action(other, 'stage', { path: 'same.js' });
  const otherVersion = (await readGitWorkspace(other)).stagedVersion;
  await assert.rejects(generateCommitMessage(cwd, { stagedVersion: otherVersion, config: {} }, assert.fail), { code: 'GIT_STALE' });
  await fs.writeFile(path.join(other, 'same.js'), 'base\n');
  const data = await readGitWorkspace(other);
  assert.equal(data.branch, 'topic');
  assert.deepEqual(data.files.map(f => f.group), ['staged', 'changes']);
  assert.match(filePatch(data, 'same.js', 'staged'), /\+topic staged/);
  assert.match(filePatch(data, 'same.js', 'changes'), /\+base/);
  await action(other, 'commit', { message: 'topic only' });
  assert.equal((await git('-C', other, 'show', 'HEAD:same.js')).stdout, 'topic staged');
  assert.equal((await git('show', ':same.js')).stdout, 'base');
  assert.equal((await readGitWorkspace(cwd)).branch, 'main');
  await assert.rejects(action(cwd, 'switch', { name: 'topic' }));
  await assert.rejects(action(cwd, 'switch', { name: '--detach' }));
});

test('initial commit, literal pathspecs, unstage and stale discard safeguards', async t => {
  const { cwd, git, write } = await fixture(t);
  const file = '[ab].js';
  await write(file, 'base\n');
  await write('a.js', 'other\n');
  await action(cwd, 'stage', { path: file });
  assert.equal((await git('diff', '--cached', '--name-only')).stdout, file);
  await action(cwd, 'unstage', { path: file });
  await action(cwd, 'stageAll');
  await action(cwd, 'commit', { message: 'initial' });
  await write(file, 'index\n');
  await action(cwd, 'stage', { path: file });
  await write(file, 'edit\n');
  const { version } = await readGitWorkspace(cwd);
  await assert.rejects(performGitAction(cwd, { version, action: 'discard', path: file }), /Confirmation/);
  await write(file, 'new edit\n');
  await assert.rejects(performGitAction(cwd, { version, action: 'discard', path: file, confirmed: true }), { code: 'GIT_STALE' });
  await action(cwd, 'discard', { path: file, confirmed: true });
  assert.equal((await fs.readFile(path.join(cwd, file), 'utf8')).trim(), 'index');
  await action(cwd, 'unstageAll');
  await git('mv', 'a.js', 'new name.js');
  await action(cwd, 'unstage', { path: 'new name.js' });
  assert.equal((await git('diff', '--cached', '--name-only')).stdout, '');
  await assert.rejects(action(cwd, 'discard', { path: 'new name.js', confirmed: true }));
  await assert.rejects(action(cwd, 'stage', { path: '../outside' }));
  await assert.rejects(action(cwd, 'clean'));
});

test('individual hunks affect only the index and are reconstructed from the git snapshot', async t => {
  const { cwd, git, write } = await fixture(t);
  const lines = Array.from({ length: 24 }, (_, i) => 'line ' + i);
  const file = 'two hunks.js';
  await write(file, lines.join('\n') + '\n');
  await git('add', '.');
  await git('commit', '-m', 'base');
  lines[0] = 'first';
  lines[23] = 'last';
  await write(file, lines.join('\n') + '\n');
  await action(cwd, 'stageHunk', { path: file, hunk: 1, patch: 'ignored' });
  assert.match((await git('show', ':' + file)).stdout, /^line 0[\s\S]+last$/);
  await action(cwd, 'stage', { path: file });
  await action(cwd, 'unstageHunk', { path: file, hunk: 0 });
  assert.match((await git('show', ':' + file)).stdout, /^line 0[\s\S]+last$/);
  assert.match(await fs.readFile(path.join(cwd, file), 'utf8'), /^first/);
  await assert.rejects(action(cwd, 'stageHunk', { path: file, hunk: 13 }));
});

test('unresolved paths stay out of stage-all and require explicit resolution', async t => {
  const { cwd, git, write } = await fixture(t);
  await write('file', 'base\n');
  await git('add', '.');
  await git('commit', '-m', 'base');
  await git('switch', '-c', 'topic');
  await write('file', 'topic\n');
  await git('commit', '-am', 'topic');
  await git('switch', 'main');
  await write('file', 'main\n');
  await git('commit', '-am', 'main');
  await assert.rejects(git('merge', 'topic'));
  await write('other', 'side edit\n');
  const { files } = await readGitWorkspace(cwd);
  assert.deepEqual(files.filter(item => item.path === 'file').map(f => f.group), ['conflicts']);
  await action(cwd, 'stageAll');
  assert.match((await git('ls-files', '-u')).stdout, /file/);
  await write('file', 'resolved\n');
  await action(cwd, 'resolve', { path: 'file', confirmed: true });
  assert.equal((await git('ls-files', '-u')).stdout, '');
});

test('local remote publish, push, fetch, ff-only pull and shared stash by object id', async t => {
  const { cwd, git, write } = await fixture(t);
  await write('file', 'base\n');
  await git('add', '.');
  await git('commit', '-m', 'base');
  const bare = path.join(cwd, '.git', 'fixture.git');
  await git('init', '--bare', bare);
  await git('remote', 'add', 'origin', bare);
  await action(cwd, 'create', { name: 'feature' });
  await action(cwd, 'publish', { name: 'origin', confirmed: true });
  await write('file', 'draft\n');
  await action(cwd, 'stash', { confirmed: true });
  const { stashes, upstream } = await readGitWorkspace(cwd);
  assert.equal(upstream, 'origin/feature');
  await action(cwd, 'applyStash', { name: stashes[0].id, confirmed: true });
  await git('commit', '-am', 'change');
  assert.equal((await readGitWorkspace(cwd)).ahead, 1);
  await action(cwd, 'push', { confirmed: true });
  await action(cwd, 'switch', { name: 'main' });
  await git('branch', '--set-upstream-to=origin/feature');
  await action(cwd, 'fetch');
  assert.equal((await readGitWorkspace(cwd)).behind, 1);
  await action(cwd, 'pull', { confirmed: true });
  assert.equal((await git('show', 'HEAD:file')).stdout, 'draft');
});

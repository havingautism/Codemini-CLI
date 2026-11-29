import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

import {
  createGitInfoReader,
  createGitWorktree,
  listGitBranches,
  parseGitWorktreeList,
  readGitInfoBatch,
  removeGitWorktree,
  sanitizeWorktreeFolderName,
} from '../codemini-web/lib/git-status.js';
import { execa } from 'execa';
import {
  buildProjectWorktreeSections,
  buildWorktreeParentMap,
  lookupProjectGitInfo,
} from '../codemini-web/client/src/lib/sidebar-project-tree.js';
import {
  buildVisibleProjectGroups,
  mergeSessionPage,
} from '../codemini-web/client/src/lib/session-ui-state.js';
import {
  getSessionSidebarSnapshot,
  searchSessionSidebar,
} from '../codemini-web/lib/session-pages.js';
import {
  closeProjectDatabasesUnderDir,
  getGlobalDatabase,
  getProjectDatabase,
  closeSqliteDatabasesForTests,
} from '../src/core/sqlite-database.js';
import { createWebRuntimeApi } from '../codemini-web/server.js';

test('parseGitWorktreeList parses primary, linked, crew, detached, and skips bare/prunable entries', () => {
  const porcelain = [
    'worktree E:/Projects/acme-web',
    'HEAD 1111111222222233333333444444445555555566',
    'branch refs/heads/feature/checkout-flow-v2',
    '',
    'worktree E:/Projects/eu-promo-checkout',
    'HEAD aaaaaaa222222233333333444444445555555566',
    'branch refs/heads/fix/eu-promo-checkout',
    'locked reason',
    '',
    'worktree E:/Projects/acme-web/.codemini/crew/worktrees/wkr_tax',
    'HEAD bbbbbbb222222233333333444444445555555566',
    'branch refs/heads/crew/tax-rules',
    '',
    'worktree E:/Projects/detached-wt',
    'HEAD ccccccc222222233333333444444445555555566',
    'detached',
    '',
    'worktree E:/Projects/deleted-wt',
    'HEAD ddddddd222222233333333444444445555555566',
    'branch refs/heads/old',
    'prunable gitdir file points to non-existent location',
  ].join('\r\n');

  const parsed = parseGitWorktreeList(porcelain);
  assert.equal(parsed.length, 4);

  assert.equal(parsed[0].key, 'e:/Projects/acme-web');
  assert.equal(parsed[0].name, 'acme-web');
  assert.equal(parsed[0].branch, 'feature/checkout-flow-v2');
  assert.equal(parsed[0].head, '1111111');
  assert.equal(parsed[0].isPrimary, true);
  assert.equal(parsed[0].isCrew, false);

  assert.equal(parsed[1].name, 'eu-promo-checkout');
  assert.equal(parsed[1].branch, 'fix/eu-promo-checkout');
  assert.equal(parsed[1].isPrimary, false);
  assert.equal(parsed[1].locked, true);

  assert.equal(parsed[2].name, 'wkr_tax');
  assert.equal(parsed[2].branch, 'crew/tax-rules');
  assert.equal(parsed[2].isPrimary, false);
  assert.equal(parsed[2].isCrew, true);

  assert.equal(parsed[3].name, 'detached-wt');
  assert.equal(parsed[3].branch, null);
  assert.equal(parsed[3].detached, true);
  assert.equal(parsed[3].head, 'ccccccc');
});

test('git info reader caches includeWorktrees separately and batch returns empty worktrees on non-git error', async () => {
  let calls = 0;
  const reader = createGitInfoReader({
    loader: async (cwd, opts) => {
      calls += 1;
      if (cwd.toLowerCase().includes('non-git')) throw new Error('Not a git repo');
      return {
        isGit: true,
        branch: 'main',
        call: calls,
        ...(opts.includeWorktrees ? { worktrees: [{ key: 'e:/repo', isPrimary: true, branch: 'main' }] } : {}),
      };
    },
    ttlMs: 1000,
  });

  const withoutWt = await reader('E:\\repo', { includeCounts: false, includeWorktrees: false });
  const withWt = await reader('E:\\repo', { includeCounts: false, includeWorktrees: true });
  assert.equal(withoutWt.call, 1);
  assert.equal(withWt.call, 2);
  assert.equal(withWt.worktrees.length, 1);

  const batch = await readGitInfoBatch(['E:\\repo', 'E:\\non-git'], {
    reader,
    includeCounts: false,
    includeWorktrees: true,
  });
  assert.equal(batch['E:\\repo'].isGit, true);
  assert.deepEqual(batch['E:\\non-git'], { isGit: false, branch: null, worktrees: [] });
});

test('buildWorktreeParentMap and buildProjectWorktreeSections group sessions cleanly by worktree', () => {
  const gitBatch = {
    'E:\\Projects\\acme-web': {
      isGit: true,
      branch: 'feature/checkout-flow-v2',
      worktrees: [
        {
          path: 'E:\\Projects\\acme-web',
          key: 'e:/Projects/acme-web',
          name: 'acme-web',
          branch: 'feature/checkout-flow-v2',
          head: '1111111',
          isPrimary: true,
          isCrew: false,
        },
        {
          path: 'E:\\Projects\\eu-promo',
          key: 'e:/Projects/eu-promo',
          name: 'eu-promo',
          branch: 'fix/eu-promo-checkout',
          head: '2222222',
          isPrimary: false,
          isCrew: false,
        },
        {
          path: 'E:\\Projects\\acme-web\\.codemini\\crew\\worktrees\\wkr_tax',
          key: 'e:/Projects/acme-web/.codemini/crew/worktrees/wkr_tax',
          name: 'wkr_tax',
          branch: 'crew/tax-rules',
          head: '3333333',
          isPrimary: false,
          isCrew: true,
        },
      ],
    },
  };

  const parentMap = buildWorktreeParentMap(['e:/Projects/acme-web'], gitBatch);
  assert.equal(parentMap.get('e:/Projects/eu-promo'), 'e:/Projects/acme-web');
  assert.equal(parentMap.get('e:/Projects/acme-web/.codemini/crew/worktrees/wkr_tax'), 'e:/Projects/acme-web');

  // If a worktree is explicitly active on its own, do not fold it into another project.
  const standaloneMap = buildWorktreeParentMap(
    ['e:/Projects/acme-web', 'e:/Projects/eu-promo'],
    gitBatch,
  );
  assert.equal(standaloneMap.has('e:/Projects/eu-promo'), false);

  const sessions = [
    {
      id: 's1',
      projectDir: 'E:\\Projects\\acme-web',
      messageCount: 2,
      runtimeStatus: 'running',
      updatedAt: '2026-11-28T00:10:00.000Z',
    },
    {
      id: 's2',
      projectDir: 'E:\\Projects\\eu-promo',
      messageCount: 3,
      runtimeStatus: 'idle',
      updatedAt: '2026-11-28T00:09:00.000Z',
    },
    {
      id: 's3',
      projectDir: 'E:\\Projects\\acme-web\\.codemini\\crew\\worktrees\\wkr_tax',
      messageCount: 1,
      runtimeStatus: 'idle',
      updatedAt: '2026-11-28T00:08:00.000Z',
    },
    {
      id: 's4',
      projectDir: 'E:\\Projects\\removed-worktree',
      groupKey: 'e:/Projects/acme-web',
      messageCount: 1,
      runtimeStatus: 'idle',
      updatedAt: '2026-11-28T00:07:00.000Z',
    },
  ];

  const grouped = buildVisibleProjectGroups({
    sessions,
    activeProjectDirs: ['e:/Projects/acme-web'],
    ready: true,
    worktreeParentByKey: parentMap,
  });
  assert.equal(grouped.length, 1);
  assert.equal(grouped[0][1].length, 4);

  const git = lookupProjectGitInfo(gitBatch, 'e:/Projects/acme-web', grouped[0][1]);
  const tree = buildProjectWorktreeSections({
    projectKey: 'e:/Projects/acme-web',
    projectPath: 'E:\\Projects\\acme-web',
    projectName: 'acme-web',
    git,
    sessions: grouped[0][1],
    currentSessionId: 's2',
    activeWorktreeKey: 'e:/Projects/eu-promo',
    currentView: 'chat',
  });

  assert.equal(tree.isGit, true);
  assert.equal(tree.worktrees.length, 3);
  const [primary, linked, crew] = tree.worktrees;
  assert.equal(primary.isPrimary, true);
  assert.equal(primary.title, 'checkout-flow-v2');
  assert.equal(primary.branchLabel, 'feature/checkout-flow-v2');
  assert.equal(primary.hasRunning, true);
  assert.deepEqual(primary.sessions.map((s) => s.id), ['s1']);

  assert.equal(linked.key, 'e:/Projects/eu-promo');
  assert.equal(linked.isActive, true);
  assert.equal(linked.branchLabel, 'fix/eu-promo-checkout');
  assert.deepEqual(linked.sessions.map((s) => s.id), ['s2']);

  assert.equal(crew.isCrew, true);
  assert.equal(crew.kind, 'crew');
  assert.equal(crew.title, 'tax-rules');
  assert.equal(crew.branchLabel, 'crew/tax-rules');
  assert.deepEqual(crew.sessions.map((s) => s.id), ['s3']);

  // Non-git fallback keeps loose sessions without worktree cards.
  const nonGit = buildProjectWorktreeSections({
    projectKey: 'e:/Projects/notes',
    git: { isGit: false, branch: null },
    sessions: [{ id: 'n1', projectDir: 'E:\\Projects\\notes', messageCount: 1 }],
  });
  assert.equal(nonGit.isGit, false);
  assert.equal(nonGit.worktrees.length, 0);
  assert.equal(nonGit.looseSessions.length, 1);
});

test('session pagination, search, and merge retain linked worktree sessions under parent project group', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-wt-pages-'));
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  process.env.CODEMINI_GLOBAL_DIR = dir;
  t.after(async () => {
    closeSqliteDatabasesForTests(dir);
    if (previous === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous;
    await fs.rm(dir, { recursive: true, force: true });
  });

  const db = getGlobalDatabase();
  const insert = db.prepare(
    'INSERT INTO sessions(id, created_at, updated_at, title, project_dir, model, message_count) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  insert.run('main-s1', '2026-11-28T00:01:00.000Z', '2026-11-28T00:01:00.000Z', 'Main task', 'E:\\repo', 'claude-opus-4-5', 2);
  insert.run('wt-s1', '2026-11-28T00:02:00.000Z', '2026-11-28T00:02:00.000Z', 'Worktree promo fix', 'E:\\repo-wt', 'gpt-5.4', 3);

  const active = ['e:/repo'];
  const extraDirsByGroup = { 'e:/repo': ['e:/repo-wt'] };

  const snapshot = getSessionSidebarSnapshot(active, { extraDirsByGroup });
  assert.deepEqual(snapshot.sessions.map((s) => s.id), ['wt-s1', 'main-s1']);
  assert.equal(snapshot.sessions[0].projectKey, 'e:/repo-wt');
  assert.equal(snapshot.sessions[0].groupKey, 'e:/repo');
  assert.equal(snapshot.sessions[0].model, 'gpt-5.4');

  const searched = searchSessionSidebar({ active, query: 'promo', extraDirsByGroup });
  assert.deepEqual(searched.sessions.map((s) => s.id), ['wt-s1']);
  assert.equal(searched.sessions[0].groupKey, 'e:/repo');

  const merged = mergeSessionPage(snapshot.sessions, [], Object.keys(snapshot.pages));
  assert.deepEqual(merged.map((s) => s.id), ['wt-s1', 'main-s1']);

  let currentWorktrees = extraDirsByGroup;
  const handle = createWebRuntimeApi({
    pool: { getSessionState: () => null },
    ensureSession: async () => {},
    loadActiveProjects: async () => ({ active }),
    listSessions: async () => [],
    resolveProjectWorktreeDirs: async () => currentWorktrees,
  });
  let status;
  let data;
  const res = {
    writeHead(code) { status = code; },
    end(value) { data = JSON.parse(value); },
  };
  await handle({ method: 'GET', url: '/api/sessions/sidebar', headers: {} }, res);
  assert.equal(status, 200);
  assert.deepEqual(data.sessions.map((s) => s.id), ['wt-s1', 'main-s1']);

  for (let i = 2; i <= 6; i++) {
    const stamp = `2026-11-28T00:0${i}:00.000Z`;
    insert.run(`wt-s${i}`, stamp, stamp, 'Worktree', 'e:/repo-wt', 'gpt-5.4', 1);
    if (i < 6) insert.run(`main-s${i}`, stamp, stamp, 'Main', 'e:/repo', 'gpt-5.4', 1);
  }
  await handle({ method: 'GET', url: '/api/sessions/sidebar', headers: {} }, res);
  const beforeRemoval = data;
  assert.equal(beforeRemoval.pages['e:/repo'].hasMore, false);
  assert.equal(beforeRemoval.pages['e:/repo-wt'].hasMore, true);
  assert.equal(beforeRemoval.sessions.filter((session) => session.projectKey === 'e:/repo').length, 5);
  const worktreePageUrl = `/api/sessions/page?groupKey=e%3A%2Frepo-wt&cursor=${beforeRemoval.pages['e:/repo-wt'].nextCursor}`;
  await handle({ method: 'GET', url: worktreePageUrl, headers: {} }, res);
  assert.deepEqual(data.sessions.map((session) => session.id), ['wt-s1']);
  assert.equal(data.hasMore, false);
  const expanded = mergeSessionPage(beforeRemoval.sessions, data.sessions);

  const older = '2026-11-28T00:00:00.000Z';
  insert.run('main-older', older, older, 'Older', 'e:/repo', 'gpt-5.4', 1);
  currentWorktrees = {};
  await handle({ method: 'GET', url: '/api/sessions/sidebar', headers: {} }, res);
  assert.equal(data.pages['e:/repo-wt'], undefined);
  assert.equal(data.pages['e:/repo'].hasMore, true);
  const refreshed = mergeSessionPage(expanded, data.sessions, Object.keys(data.pages));
  assert.deepEqual(refreshed.map((session) => session.id), ['main-s5', 'main-s4', 'main-s3', 'main-s2', 'main-s1']);
  const mainPageUrl = `/api/sessions/page?groupKey=e%3A%2Frepo&cursor=${data.pages['e:/repo'].nextCursor}`;
  await handle({ method: 'GET', url: mainPageUrl, headers: {} }, res);
  assert.deepEqual(data.sessions.map((session) => session.id), ['main-older']);
  await handle({ method: 'GET', url: worktreePageUrl, headers: {} }, res);
  assert.deepEqual(data, { sessions: [], hasMore: false, nextCursor: null });
  assert.equal(db.prepare("SELECT count(*) AS count FROM sessions WHERE id LIKE 'wt-%'").get().count, 6);
});

test('sanitizeWorktreeFolderName normalizes slashes, invalid chars, and Windows reserved names', () => {
  assert.equal(sanitizeWorktreeFolderName('feat/login-flow'), 'feat-login-flow');
  assert.equal(sanitizeWorktreeFolderName('fix:auth?v2'), 'fix-auth-v2');
  assert.equal(sanitizeWorktreeFolderName('CON'), 'CON-wt');
  assert.equal(sanitizeWorktreeFolderName('...'), '');
});

test('createGitWorktree creates linked worktree under .codemini/worktrees, excludes it, and rejects invalid/duplicate names', async (t) => {
  const repoDir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-create-wt-'));
  t.after(async () => {
    closeProjectDatabasesUnderDir(repoDir);
    await fs.rm(repoDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 });
  });

  await execa('git', ['init', '-b', 'main'], { cwd: repoDir });
  await execa('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
  await execa('git', ['config', 'user.name', 'Test User'], { cwd: repoDir });
  await fs.writeFile(path.join(repoDir, 'README.md'), '# hello\n', 'utf8');
  await execa('git', ['add', 'README.md'], { cwd: repoDir });
  await execa('git', ['commit', '-m', 'init'], { cwd: repoDir });

  // Invalid names rejected with 400.
  await assert.rejects(
    createGitWorktree(repoDir, { name: 'bad name with spaces' }),
    (err) => err?.statusCode === 400,
  );
  await assert.rejects(
    createGitWorktree(repoDir, { name: '-leading-dash' }),
    (err) => err?.statusCode === 400,
  );

  // Create a new worktree with a slash branch name.
  const created = await createGitWorktree(repoDir, { name: 'feat/sidebar-modal' });
  assert.equal(created.ok, true);
  assert.equal(created.worktree.branch, 'feat/sidebar-modal');
  assert.equal(created.worktree.name, 'feat-sidebar-modal');
  assert.equal(created.worktree.isPrimary, false);
  assert.equal(created.worktree.isCrew, false);
  assert.equal(created.worktrees.length, 2);

  // Main repo git status remains clean because .codemini/worktrees/ was added to .git/info/exclude.
  const statusOut = await execa('git', ['status', '--porcelain'], { cwd: repoDir });
  assert.equal(statusOut.stdout.trim(), '');

  // Duplicate worktree folder rejected with 409.
  await assert.rejects(
    createGitWorktree(repoDir, { name: 'feat/sidebar-modal' }),
    (err) => err?.statusCode === 409,
  );

  // Existing unattached branch can also be checked out into a new worktree.
  await execa('git', ['branch', 'hotfix-existing'], { cwd: repoDir });
  const existingBranchWt = await createGitWorktree(repoDir, { name: 'hotfix-existing' });
  assert.equal(existingBranchWt.ok, true);
  assert.equal(existingBranchWt.worktree.branch, 'hotfix-existing');
  assert.equal(existingBranchWt.worktrees.length, 3);

  // Reader invalidate clears cache so fresh worktrees are fetched.
  let loadCount = 0;
  const reader = createGitInfoReader({
    loader: async () => ({ isGit: true, branch: 'main', worktrees: [], count: ++loadCount }),
    ttlMs: 60_000,
  });
  assert.equal((await reader(repoDir, { includeCounts: false, includeWorktrees: true })).count, 1);
  assert.equal((await reader(repoDir, { includeCounts: false, includeWorktrees: true })).count, 1);
  reader.invalidate(repoDir);
  assert.equal((await reader(repoDir, { includeCounts: false, includeWorktrees: true })).count, 2);

  // listGitBranches returns current branch first and includes created branches.
  const branchInfo = await listGitBranches(repoDir);
  assert.equal(branchInfo.current, 'main');
  assert.ok(branchInfo.branches.includes('feat/sidebar-modal'));
  assert.ok(branchInfo.branches.includes('hotfix-existing'));

  // Create a worktree explicitly based on a non-HEAD branch.
  const fromBase = await createGitWorktree(repoDir, {
    name: 'feat/from-hotfix',
    baseRef: 'hotfix-existing',
  });
  assert.equal(fromBase.ok, true);
  assert.equal(fromBase.existedBranch, false);

  // Removing primary worktree is refused.
  await assert.rejects(
    removeGitWorktree(repoDir, {
      worktreePath: repoDir,
      beforeRemove: () => assert.fail('primary worktree must fail before terminal cleanup'),
    }),
    (err) => err?.statusCode === 400,
  );

  // Dirty worktree refuses removal without force, setting err.dirty = true.
  await fs.writeFile(path.join(created.worktree.path, 'dirty.txt'), 'uncommitted\n', 'utf8');
  if (process.platform === 'win32') {
    const nested = path.join(created.worktree.path, 'long-path-'.repeat(13), 'nested-'.repeat(19));
    await fs.mkdir(nested, { recursive: true });
    await fs.writeFile(path.join(nested, 'untracked.txt'), 'long Windows path\n');
  }
  await assert.rejects(
    removeGitWorktree(repoDir, {
      worktreePath: created.worktree.path,
      beforeRemove: () => assert.fail('dirty worktree must fail before terminal cleanup'),
    }),
    (err) => err?.statusCode === 409 && err?.dirty === true,
  );

  // Force remove dirty worktree + deleteBranch removes both folder and branch.
  const worktreeDatabase = getProjectDatabase(created.worktree.path);
  const forcedRemoved = await removeGitWorktree(repoDir, {
    worktreePath: created.worktree.path,
    force: true,
    deleteBranch: true,
    beforeRemove: async (validatedPath) => {
      assert.equal(validatedPath, created.worktree.path);
      await fs.access(path.join(validatedPath, 'dirty.txt'));
      closeProjectDatabasesUnderDir(validatedPath);
    },
  });
  assert.equal(forcedRemoved.ok, true);
  assert.throws(() => worktreeDatabase.exec('SELECT 1'), /database is not open/i);
  assert.equal(forcedRemoved.branchDeleted, true);
  const afterForcedBranches = await listGitBranches(repoDir);
  assert.equal(afterForcedBranches.branches.includes('feat/sidebar-modal'), false);

  // Clean worktree removes without force and keeps branch when deleteBranch is false.
  const cleanRemoved = await removeGitWorktree(repoDir, {
    worktreePath: existingBranchWt.worktree.path,
    force: false,
    deleteBranch: false,
  });
  assert.equal(cleanRemoved.ok, true);
  assert.equal(cleanRemoved.branchDeleted, false);
  const afterCleanBranches = await listGitBranches(repoDir);
  assert.equal(afterCleanBranches.branches.includes('hotfix-existing'), true);

  await execa('git', ['commit', '--allow-empty', '-m', 'unique worktree commit'], { cwd: fromBase.worktree.path });
  const keptBranch = await removeGitWorktree(repoDir, {
    worktreePath: fromBase.worktree.path,
    force: true,
    deleteBranch: true,
  });
  assert.equal(keptBranch.branchDeleted, false);
  assert.match(keptBranch.branchDeleteError, /not fully merged/i);
  assert.ok((await listGitBranches(repoDir)).branches.includes('feat/from-hotfix'));

  const concurrent = await Promise.allSettled([
    createGitWorktree(repoDir, { name: 'feat/concurrent' }),
    createGitWorktree(repoDir, { name: 'feat/concurrent' }),
  ]);
  assert.equal(concurrent.filter((outcome) => outcome.status === 'fulfilled').length, 1);
  const [{ value: winner }] = concurrent.filter((outcome) => outcome.status === 'fulfilled');
  await fs.access(path.join(winner.worktree.path, 'README.md'));
});

test('buildProjectWorktreeSections keeps card order stable regardless of active worktree', () => {
  const git = {
    isGit: true,
    branch: 'main',
    worktrees: [
      { path: 'E:\\repo', key: 'e:/repo', name: 'repo', branch: 'main', isPrimary: true, isCrew: false },
      { path: 'E:\\repo\\.codemini\\worktrees\\zebra', key: 'e:/repo/.codemini/worktrees/zebra', name: 'zebra', branch: 'zebra', isPrimary: false, isCrew: false },
      { path: 'E:\\repo\\.codemini\\worktrees\\alpha', key: 'e:/repo/.codemini/worktrees/alpha', name: 'alpha', branch: 'alpha', isPrimary: false, isCrew: false },
      { path: 'E:\\repo\\.codemini\\crew\\worktrees\\wkr_1', key: 'e:/repo/.codemini/crew/worktrees/wkr_1', name: 'wkr_1', branch: 'crew/task', isPrimary: false, isCrew: true },
    ],
  };

  const activeAlpha = buildProjectWorktreeSections({
    projectKey: 'e:/repo',
    git,
    sessions: [],
    activeWorktreeKey: 'e:/repo/.codemini/worktrees/alpha',
    currentView: 'chat',
  });
  const activeZebra = buildProjectWorktreeSections({
    projectKey: 'e:/repo',
    git,
    sessions: [],
    activeWorktreeKey: 'e:/repo/.codemini/worktrees/zebra',
    currentView: 'chat',
  });

  const expectedOrder = ['main', 'alpha', 'zebra', 'task'];
  assert.deepEqual(activeAlpha.worktrees.map((w) => w.title), expectedOrder);
  assert.deepEqual(activeZebra.worktrees.map((w) => w.title), expectedOrder);
  assert.equal(activeZebra.worktrees[2].isActive, true);
});

test('removeGitWorktree matches a worktree reported through a junction or 8.3 short name', async (t) => {
  if (process.platform !== 'win32') {
    t.skip('Windows junction and 8.3 short-name lookup only');
    return;
  }
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-wt-alias-'));
  const repoDir = path.join(base, 'repo');
  const aliasPath = path.join(base, 'repo-alias');
  t.after(async () => {
    await fs.rm(base, { recursive: true, force: true });
  });
  await fs.mkdir(repoDir, { recursive: true });
  await execa('git', ['init', '-q'], { cwd: repoDir });
  await execa('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: repoDir });
  await execa('cmd', ['/c', 'mklink', '/J', aliasPath, repoDir]);

  // Junction paths resolve to the git-reported primary worktree, so the guard applies.
  await assert.rejects(
    removeGitWorktree(aliasPath, { worktreePath: aliasPath }),
    (err) => err?.statusCode === 400 && /primary worktree/i.test(err.message),
  );
});

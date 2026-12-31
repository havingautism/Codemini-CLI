import { createHash } from 'node:crypto';
import path from 'node:path';
import { readGitDiffData, runGit } from './git-status.js';
import { gitHunks } from '../shared/git-hunks.js';

const active = new Set();
const confirmed = new Set(['discard', 'push', 'publish', 'pull', 'stash', 'applyStash', 'resolve']);

function problem(message, statusCode = 400, code = 'GIT_ERROR') {
  return Object.assign(new Error(message), { statusCode, code });
}

async function git(cwd, args, input) {
  const result = await runGit(cwd, ['--literal-pathspecs', ...args], { input, timeout: 90000 });
  if (result.exitCode !== 0) {
    if (result.timedOut) throw problem('Git timed out', 504);
    const message = String(result.stderr || result.stdout || 'Git operation failed')
      .replace(/(https?:\/\/)[^/\s]+@/gi, '$1***@').trim().slice(-1800);
    throw problem(message);
  }
  return result.stdout;
}

export async function gitRoot(cwd) {
  if (!cwd || !path.isAbsolute(cwd)) throw problem('Missing session project', 404);
  return path.resolve(await git(cwd, ['rev-parse', '--show-toplevel']));
}

async function readWorkspace(root) {
  const [data, tracking, remoteList, stashList] = await Promise.all([
    readGitDiffData(root, { split: true }),
    git(root, ['for-each-ref', '--format=%(HEAD)%09%(upstream:short)%09%(upstream:remotename)%09%(upstream:remoteref)', 'refs/heads']),
    git(root, ['remote']),
    git(root, ['stash', 'list', '-n', '30', '--format=%H%x09%s']),
  ]);
  const [, upstream = '', remote = '', target = ''] = (tracking.split('\n').find(line => line.startsWith('*\t')) || '').split('\t');
  const remotes = remoteList.split('\n').filter(name => name && !name.startsWith('-'));
  const stashes = stashList.split('\n').filter(Boolean).map(line => {
    const [id, ...parts] = line.split('\t');
    return { id, title: parts.join(' ') };
  });
  let ahead = 0, behind = 0;
  if (upstream && data.head) {
    const counts = await runGit(root, ['rev-list', '--count', '--left-right', 'HEAD...@{upstream}']);
    if (counts.exitCode === 0) [ahead, behind] = counts.stdout.split(/\s+/).map(Number);
  }
  // Bind even two identical, clean checkouts to their own worktree and HEAD.
  const version = createHash('sha256').update(JSON.stringify([
    root, data.head, data.branch, data.files, upstream, remote, target, remotes, stashes,
  ])).update(data.patch).digest('hex');
  return { ...data, root, upstream, remote, target, remotes, ahead, behind, stashes, version };
}

export async function readGitWorkspace(cwd) {
  return readWorkspace(await gitRoot(cwd));
}

function validateBranch(name) {
  if (typeof name !== 'string' || !name || name.startsWith('-') || name.includes('\0') || name.includes('@{')) {
    throw problem('Invalid branch');
  }
}

async function applyAction(cwd, state, request) {
  const { action, path: filePath, message, name, confirmed: accepted } = request;
  const { files, branch, head, remotes, remote, target } = state;
  if (confirmed.has(action) && accepted !== true) throw problem('Confirmation required');
  const find = group => files.find(file => file.path === filePath && file.group === group);
  const conflicts = files.some(file => file.group === 'conflicts');
  const trackedChanges = files.some(file => file.status !== '?');
  const hasUpstream = remotes.includes(remote) && target.startsWith('refs/heads/');
  switch (action) {
    case 'stageHunk':
    case 'unstageHunk': {
      const reverse = action === 'unstageHunk';
      const file = find(reverse ? 'staged' : 'changes');
      if (!file || !Number.isInteger(request.hunk)) throw problem('Invalid hunk');
      // Never accept patch contents or paths to apply from the browser.
      const chunk = gitHunks(file, state.patch.slice(file.start, file.end))[request.hunk];
      if (!chunk) throw problem('Hunk not found');
      const patch = chunk.header + chunk.body;
      await git(cwd, ['apply', '--cached', '--whitespace=nowarn', ...(reverse ? ['-R'] : []), '-'],
        patch.endsWith('\n') ? patch : patch + '\n');
      break;
    }
    case 'stage':
    case 'stageAll':
    case 'unstage':
    case 'unstageAll':
    case 'resolve': {
      const unstage = action.startsWith('unstage');
      const group = unstage ? 'staged' : action === 'resolve' ? 'conflicts' : 'changes';
      const items = files.filter(file => file.group === group && (action.endsWith('All') || file.path === filePath));
      if (!items.length) throw problem('No matching changes');
      // Git rename records describe two index paths. Never interpret glob or
      // pathspec magic in user filenames, including a leading colon.
      const paths = items.flatMap(item => item.status === 'R' ? [item.oldPath, item.path] : [item.path]);
      const args = unstage ? ['reset', '-q'] : ['add', '-A'];
      await git(cwd, [...args, '--pathspec-from-file=-', '--pathspec-file-nul'], paths.join('\0') + '\0');
      break;
    }
    case 'discard': {
      const file = find('changes');
      if (!file || !['M', 'D'].includes(file.status)) throw problem('Only tracked edits can be discarded');
      await git(cwd, ['restore', '--worktree', '--', file.path]);
      break;
    }
    case 'commit':
      if (conflicts || !files.some(file => file.staged)) throw problem('No committable staged changes');
      if (typeof message !== 'string' || !message.trim() || message.length > 16000 || message.includes('\0')) throw problem('Invalid commit message');
      await git(cwd, ['commit', '-F', '-'], message);
      break;
    case 'create':
    case 'switch':
      validateBranch(name);
      if (action === 'switch' && !state.localBranches.includes(name)) throw problem('Unknown local branch');
      await git(cwd, ['switch', ...(action === 'create' ? ['-c'] : []), name]);
      break;
    case 'fetch':
      if (!remotes.length) throw problem('No remotes configured');
      await git(cwd, ['fetch', '--all', '--no-recurse-submodules']);
      break;
    case 'pull':
      if (!branch || !hasUpstream) throw problem('Missing upstream');
      await git(cwd, ['pull', '--no-rebase', '--ff-only', '--no-autostash', '--', remote, target]);
      break;
    case 'push':
    case 'publish': {
      const publish = action === 'publish';
      if (!branch || !head || (publish ? state.upstream || !remotes.includes(name) : !hasUpstream)) throw problem('Invalid push target');
      const source = 'refs/heads/' + branch;
      await git(cwd, ['push', ...(publish ? ['--set-upstream'] : []), '--', publish ? name : remote, source + ':' + (publish ? source : target)]);
      break;
    }
    case 'stash':
      if (conflicts || !head || !trackedChanges) throw problem('No tracked changes to stash');
      await git(cwd, ['stash', 'push', '-m', 'Codemini · ' + state.current]);
      break;
    case 'applyStash':
      if (conflicts || !state.stashes.some(stash => stash.id === name)) throw problem('Unknown stash');
      await git(cwd, ['stash', 'apply', name]);
      break;
    default:
      throw problem('Unknown Git operation');
  }
}

export async function performGitAction(cwd, request) {
  const root = await gitRoot(cwd);
  if (active.has(root)) throw problem('Git is busy', 409, 'GIT_BUSY');
  active.add(root);
  try {
    const state = await readWorkspace(root);
    if (state.version !== request.version) throw problem('Git state changed', 409, 'GIT_STALE');
    await applyAction(root, state, request);
    return { ok: true };
  } finally {
    active.delete(root);
  }
}

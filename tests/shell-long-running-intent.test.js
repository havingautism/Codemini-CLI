import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isLikelyLongRunningCommand,
  isSimpleShellCommand,
  stripShellRedirections,
} from '../src/core/shell.js';
import { shellCommandForBackgroundTask } from '../src/core/tools.js';

test('redirection targets do not make a command look long-running', () => {
  for (const command of [
    'cd /repo && find src test -type f 2>/dev/null | head -50',
    'ls >/dev/null 2>&1',
    'cat notes.txt &> /dev/null',
    'grep -r foo . 2> /dev/null',
    'wc -l < /dev/stdin',
    'Get-ChildItem -Recurse 2>$null',
    'Get-Content a.txt *>$null',
    'dir > NUL',
    'type a.txt 2>nul',
  ]) {
    assert.equal(isLikelyLongRunningCommand(command), false, command);
  }
});

test('real services are still detected after redirections are removed', () => {
  for (const command of [
    'npm run dev',
    'npm run dev 2>/dev/null',
    'vite --port 3000 2>&1',
    'python -m http.server 8000 > server.log 2>&1',
    'pnpm start >/dev/null',
  ]) {
    assert.equal(isLikelyLongRunningCommand(command), true, command);
  }
});

test('stripShellRedirections removes POSIX and PowerShell redirections only', () => {
  assert.equal(stripShellRedirections('find . 2>/dev/null | head'), 'find . | head');
  assert.equal(stripShellRedirections('node s.js > "out file.log" 2>&1'), 'node s.js');
  assert.equal(stripShellRedirections('Get-Item x 2>$null'), 'Get-Item x');
  assert.equal(stripShellRedirections('sort < in.txt'), 'sort');
});

test('isSimpleShellCommand accepts one program and rejects lists, pipes and builtins', () => {
  assert.equal(isSimpleShellCommand('npm run dev'), true);
  assert.equal(isSimpleShellCommand('node server.js > log 2>&1'), true);
  for (const command of [
    'cd /repo && npm run dev',
    'cd /repo',
    'npm run dev | tee log',
    'a; b',
    'a || b',
    '(cd x; y)',
    'PORT=3000 node server.js',
    'npm run dev &',
    'export A=1',
    'echo a\nnpm run dev',
  ]) {
    assert.equal(isSimpleShellCommand(command), false, command);
  }
});

test('background bash commands get exec only when they are a single simple command', () => {
  const bash = { command: '/bin/bash', args: ['-lc'] };
  assert.equal(shellCommandForBackgroundTask('npm run dev', bash, 'linux'), 'exec npm run dev');
  assert.equal(
    shellCommandForBackgroundTask('cd /repo && find src 2>/dev/null | head -50', bash, 'linux'),
    'cd /repo && find src 2>/dev/null | head -50',
  );
  assert.equal(shellCommandForBackgroundTask('npm run dev | tee log', bash, 'darwin'), 'npm run dev | tee log');
  assert.equal(shellCommandForBackgroundTask('npm run dev', bash, 'win32'), 'npm run dev');
  assert.equal(shellCommandForBackgroundTask('npm run dev', { command: 'pwsh', args: [] }, 'linux'), 'npm run dev');
});

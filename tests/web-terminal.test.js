import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  _resetTerminalSessionsForTests,
  buildPowerShellColorBootstrap,
  buildTerminalColorEnv,
  closeTerminal,
  formatTerminalPlainText,
  getTerminalSnapshot,
  resizeTerminal,
  restartTerminal,
  runTerminalCommand,
  stopTerminal,
  writeTerminalInput,
  stripAnsi,
} from '../codemini-web/lib/web-terminal.js';
import { ensureNodePtySpawnHelperExecutable } from '../codemini-web/lib/node-pty-spawn-helper.js';
import { platformShellDefault } from '../src/core/shell.js';

async function withTempCwd(fn) {
  const testRoot = path.join(process.cwd(), '.codemini', 'test-terminal');
  await fs.mkdir(testRoot, { recursive: true });
  const cwd = await fs.mkdtemp(path.join(testRoot, 'codemini-term-'));
  try {
    return await fn(cwd);
  } finally {
    await _resetTerminalSessionsForTests();
    await fs.rm(cwd, {
      recursive: true,
      force: true,
      // On Windows the ConPTY process may release its cwd after the host exits.
      maxRetries: process.platform === 'win32' ? 16 : 10,
      retryDelay: 50,
    });
  }
}

test('stripAnsi removes color codes', () => {
  assert.equal(stripAnsi('\u001b[32mok\u001b[0m'), 'ok');
});

test('terminal environment requests truecolor ANSI output', () => {
  const env = buildTerminalColorEnv({ NO_COLOR: '1', PATH: 'test-path' });
  assert.equal(env.TERM, 'xterm-256color');
  assert.equal(env.COLORTERM, 'truecolor');
  assert.equal(env.FORCE_COLOR, '1');
  assert.equal(env.NO_COLOR, undefined);
  assert.equal(env.PATH, 'test-path');
});

test('PowerShell bootstrap configures semantic command and file colors', () => {
  const bootstrap = buildPowerShellColorBootstrap();
  assert.match(bootstrap, /\$PSStyle\.FileInfo\.Directory=.*BrightBlue/);
  assert.match(bootstrap, /Extension\['\.ts'\].*BrightCyan/);
  assert.match(bootstrap, /Extension\['\.json'\].*BrightYellow/);
  assert.match(bootstrap, /Set-PSReadLineOption -Colors/);
});

function foregroundAt(raw, text) {
  const index = raw.indexOf(text);
  assert.ok(index >= 0, `missing terminal text: ${text}`);
  let foreground;
  // ConPTY may insert cursor controls and move the reset to the next line.
  // Check the SGR state at the filename, rather than its exact byte layout.
  for (const match of raw.slice(0, index).matchAll(/\u001b\[([0-9;]*)m/g)) {
    for (const code of match[1].split(';').map(Number)) {
      if (code === 0 || code === 39) foreground = undefined;
      else if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97)) foreground = code;
    }
  }
  return foreground;
}

test('terminal color assertions follow active color across cursor movement and delayed resets', () => {
  assert.equal(foregroundAt('\u001b[94m\u001b[16Csample-folder\r\n\u001b[m', 'sample-folder'), 94);
  assert.equal(foregroundAt('\u001b[94m\u001b[0msample-folder', 'sample-folder'), undefined);
  assert.equal(foregroundAt('\u001b[94m\u001b[39msample-folder', 'sample-folder'), undefined);
  assert.equal(foregroundAt('\u001b[1;96msample.ts', 'sample.ts'), 96);
});

test(
  'PowerShell 7 terminal emits ANSI colors for directory listings',
  { skip: process.platform !== 'win32' },
  async () => {
    await withTempCwd(async (cwd) => {
      await fs.mkdir(path.join(cwd, 'sample-folder'));
      await fs.writeFile(path.join(cwd, 'sample.ts'), 'export {};\n', 'utf8');
      await fs.writeFile(path.join(cwd, 'config.json'), '{}\n', 'utf8');

      runTerminalCommand({
        cwd,
        command: 'Get-ChildItem',
        shellDefault: 'powershell',
      });

      let raw = '';
      for (let index = 0; index < 50; index += 1) {
        raw = getTerminalSnapshot(cwd, 'powershell').data;
        if (
          raw.includes('sample-folder')
          && raw.includes('sample.ts')
          && raw.includes('config.json')
        ) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }

      assert.equal(foregroundAt(raw, 'sample-folder'), 94, 'directories must be bright blue');
      assert.equal(foregroundAt(raw, 'sample.ts'), 96, 'TypeScript files must be bright cyan');
      assert.equal(foregroundAt(raw, 'config.json'), 93, 'JSON files must be bright yellow');
    });
  },
);

test(
  'repairs node-pty spawn-helper execute bit on macOS',
  { skip: process.platform !== 'darwin' },
  async () => {
    const { helpers } = ensureNodePtySpawnHelperExecutable();
    if (!helpers.length) return;
    const helper = helpers[0];
    const previous = (await fs.stat(helper)).mode;
    await fs.chmod(helper, previous & ~0o111);
    try {
      const result = ensureNodePtySpawnHelperExecutable();
      assert.ok(result.repaired.includes(helper));
      assert.notEqual((await fs.stat(helper)).mode & 0o111, 0);
    } finally {
      await fs.chmod(helper, previous | 0o111);
    }
  },
);

test('formatTerminalPlainText is copy-friendly', () => {
  const text = formatTerminalPlainText(
    [
      { kind: 'sys', text: 'pwsh · /tmp' },
      { kind: 'in', text: 'echo hi' },
      { kind: 'out', text: 'hi' },
    ],
    { shell: 'pwsh', cwd: '/tmp' },
  );
  assert.match(text, /^pwsh · \/tmp\n/);
  assert.match(text, /PS \/tmp> echo hi\n/);
  assert.match(text, /\nhi$/);
  assert.equal(text.match(/pwsh · \/tmp/g)?.length, 1);
});

test('Windows ignores a legacy bash default while Unix keeps the configured shell', () => {
  assert.equal(platformShellDefault('bash', 'win32'), 'powershell');
  for (const platform of ['linux', 'darwin']) {
    for (const shell of ['bash', 'powershell']) assert.equal(platformShellDefault(shell, platform), shell);
  }
});

test('Windows terminal starts and restarts PowerShell with a saved bash default', { skip: process.platform !== 'win32' }, async () => {
  await withTempCwd(async (cwd) => {
    const tab = 'legacy-bash';
    const snapshot = () => getTerminalSnapshot(cwd, 'bash', tab);
    for (const restart of [false, true]) {
      const initial = restart ? restartTerminal(cwd, 'bash', tab).snapshot : snapshot();
      assert.match(initial.shell, /^(pwsh|powershell)$/i);
      writeTerminalInput(cwd, "Write-Output ('PS_VERSION_' + $PSVersionTable.PSVersion.Major)\r", 'bash', tab);
      for (let i = 0; i < 100 && !/PS_VERSION_\d/.test(stripAnsi(snapshot().data)); i++) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      assert.match(stripAnsi(snapshot().data), initial.shell === 'pwsh' ? /PS_VERSION_7/ : /PS_VERSION_5/);
    }
  });
});

test('web terminal runs hand-typed commands through a PTY', async () => {
  await withTempCwd(async (cwd) => {
    const shellDefault = process.platform === 'win32' ? 'powershell' : 'bash';
    const command =
      process.platform === 'win32'
        ? 'Write-Output hello-terminal'
        : 'echo hello-terminal';
    const started = runTerminalCommand({
      cwd,
      command,
      shellDefault,
      // Would previously fail under safe_mode allowlists; must be ignored.
      config: {
        policy: {
          safe_mode: true,
          allow_dangerous_commands: false,
          command_allowlist: ['echo'],
          blocked_command_patterns: [],
        },
      },
    });
    assert.equal(started.ok, true);

    let snap;
    for (let i = 0; i < 40; i += 1) {
      snap = getTerminalSnapshot(cwd, shellDefault);
      const occurrences = stripAnsi(snap.data).match(/hello-terminal/g)?.length || 0;
      if (occurrences >= 2) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }

    snap = getTerminalSnapshot(cwd, shellDefault);
    assert.ok(
      (stripAnsi(snap.data).match(/hello-terminal/g)?.length || 0) >= 2,
      'expected the command echo and command output',
    );
  });
});

test('named tabs isolate PTYs and closing a tab prevents stale input from reopening it', async () => {
  await withTempCwd(async (cwd) => {
    const powershell = process.platform === 'win32';
    const shell = powershell ? 'powershell' : 'bash';
    const command = (word) => powershell ? `Write-Output ('TAB_' + '${word}')` : `printf '%s%s\\n' TAB_ ${word}`;
    runTerminalCommand({ cwd, command: command('FIRST'), terminalId: 'first', shellDefault: shell });
    runTerminalCommand({ cwd, command: command('SECOND'), terminalId: 'second', shellDefault: shell });
    async function waitForOutput(tab, marker) {
      for (let index = 0; index < 100; index += 1) {
        const { data } = getTerminalSnapshot(cwd, shell, tab);
        if (stripAnsi(data).includes(marker)) return stripAnsi(data);
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      assert.fail(`Terminal ${tab} did not produce ${marker}`);
    }
    const [first, second] = await Promise.all([
      waitForOutput('first', 'TAB_FIRST'),
      waitForOutput('second', 'TAB_SECOND'),
    ]);
    assert.doesNotMatch(first, /TAB_SECOND/);
    assert.doesNotMatch(second, /TAB_FIRST/);
    assert.equal(closeTerminal(cwd, 'first').ok, true);
    assert.equal(writeTerminalInput(cwd, 'ignored', shell, 'first').ok, false);
    assert.equal(getTerminalSnapshot(cwd, shell, 'first'), null);
    writeTerminalInput(cwd, `${command('AFTER')}\r`, shell, 'second');
    await waitForOutput('second', 'TAB_AFTER');
    closeTerminal(cwd, 'second');
  });
});

test('web terminal preserves shell state between commands', async () => {
  await withTempCwd(async (cwd) => {
    const shellDefault = process.platform === 'win32' ? 'powershell' : 'bash';
    const setCommand =
      process.platform === 'win32'
        ? "$env:CODEMINI_TERM_STATE='kept'"
        : 'export CODEMINI_TERM_STATE=kept';
    const readCommand =
      process.platform === 'win32'
        ? 'Write-Output "STATE=$env:CODEMINI_TERM_STATE"'
        : 'printf "STATE=%s\\n" "$CODEMINI_TERM_STATE"';

    runTerminalCommand({
      cwd,
      command: setCommand,
      shellDefault,
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    runTerminalCommand({
      cwd,
      command: readCommand,
      shellDefault,
    });

    let snap;
    for (let i = 0; i < 40; i += 1) {
      snap = getTerminalSnapshot(cwd, shellDefault);
      if (stripAnsi(snap.data).includes('STATE=kept')) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.match(stripAnsi(snap?.data), /STATE=kept/);
  });
});

test('rapid terminal resizes do not duplicate a hand-typed command', async () => {
  await withTempCwd(async (cwd) => {
    const shellDefault = process.platform === 'win32' ? 'powershell' : 'bash';
    const markerFile = path.join(cwd, 'resize-runs.txt');
    const command =
      process.platform === 'win32'
        ? "Add-Content -LiteralPath 'resize-runs.txt' -Value 'ran'"
        : "printf 'ran\\n' >> resize-runs.txt";

    getTerminalSnapshot(cwd, shellDefault);
    for (let index = 0; index < 40; index += 1) {
      const current = getTerminalSnapshot(cwd, shellDefault);
      if (
        current.connected &&
        /[%$#>] ?$/.test(stripAnsi(current.data).trimEnd())
      ) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    writeTerminalInput(cwd, `${command}\r`, shellDefault);
    for (let index = 0; index < 24; index += 1) {
      resizeTerminal(
        cwd,
        index % 2 === 0 ? 54 : 92,
        24,
        shellDefault,
      );
    }

    for (let index = 0; index < 40; index += 1) {
      if ((await fs.readFile(markerFile, 'utf8').catch(() => '')).includes('ran')) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    // ConPTY can redraw the input while resizing. Check execution itself.
    await new Promise((resolve) => setTimeout(resolve, 150));
    const runs = (await fs.readFile(markerFile, 'utf8').catch(() => '')).match(/\bran\b/g) || [];
    assert.equal(runs.length, 1, 'expected one execution for one submitted command');
  });
});

test('stopping a command emits one termination message', async () => {
  await withTempCwd(async (cwd) => {
    const shellDefault = process.platform === 'win32' ? 'powershell' : 'bash';
    const longCommand =
      process.platform === 'win32'
        ? 'Start-Sleep -Seconds 5'
        : 'sleep 5';
    const started = runTerminalCommand({
      cwd,
      command: longCommand,
      shellDefault,
    });
    assert.equal(started.ok, true);

    const stopped = stopTerminal(cwd);
    assert.equal(stopped.stopped, true);
    await new Promise((resolve) => setTimeout(resolve, 300));

    const snap = getTerminalSnapshot(cwd, shellDefault);
    const terminationLines = snap.lines.filter(
      (line) =>
        line.kind === 'sys' &&
        (/^stopped\b/.test(line.text) || /^exit signal\b/.test(line.text)),
    );
    assert.deepEqual(
      terminationLines.map((line) => line.text),
      [`stopped: ${longCommand}`],
    );
  });
});

test('restarting a terminal discards output from the previous PTY', async () => {
  await withTempCwd(async (cwd) => {
    const shellDefault = process.platform === 'win32' ? 'powershell' : 'bash';
    const longCommand =
      process.platform === 'win32'
        ? 'ping -t 127.0.0.1'
        : 'while true; do echo OLD_OUTPUT; sleep 0.1; done';
    runTerminalCommand({
      cwd,
      command: longCommand,
      shellDefault,
    });
    await new Promise((resolve) => setTimeout(resolve, 250));

    restartTerminal(cwd, shellDefault);
    await new Promise((resolve) => setTimeout(resolve, 500));

    const text = stripAnsi(getTerminalSnapshot(cwd, shellDefault).data);
    assert.doesNotMatch(text, /ping -t|OLD_OUTPUT|Control-C/);
  });
});

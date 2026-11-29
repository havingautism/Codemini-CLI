import test from 'node:test';
import assert from 'node:assert/strict';
import { runShellCommand } from '../src/core/shell.js';

test('runShellCommand timeout settles when a command outlives its limit', async () => {
  const outcome = await runShellCommand({
    command: process.platform === 'win32' ? 'Start-Sleep -Seconds 30' : 'sleep 30',
    shell: process.platform === 'win32' ? 'powershell' : 'bash',
    timeoutMs: 200,
    config: { sandbox: { enabled: false } },
  }).catch((error) => error);

  assert.match(outcome?.message || '', /timed out after 200ms/);
});

test('runShellCommand aborts a running command and waits for process settlement', async () => {
  const controller = new AbortController();
  const startedAt = Date.now();
  const running = runShellCommand({
    command: process.platform === 'win32' ? 'Start-Sleep -Seconds 30' : 'sleep 30',
    shell: process.platform === 'win32' ? 'powershell' : 'bash',
    timeoutMs: 30_000,
    signal: controller.signal,
    config: { sandbox: { enabled: false } },
  });
  setTimeout(() => controller.abort(), 50);

  await assert.rejects(running, (error) => error?.code === 'ABORT_ERR');
  assert.ok(Date.now() - startedAt < 5_000);
});

test('runShellCommand rejects a signal aborted before dispatch', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    runShellCommand({
      command: 'echo unreachable',
      signal: controller.signal,
      config: { sandbox: { enabled: false } },
    }),
    (error) => error?.code === 'ABORT_ERR',
  );
});

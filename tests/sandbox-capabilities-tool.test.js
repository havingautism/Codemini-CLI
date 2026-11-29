import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

async function readTools() {
  return fs.readFile('src/core/tools.js', 'utf8');
}

test('shell tool descriptions point to platform-appropriate capability checks', async () => {
  const source = await readTools();
  assert.match(source, /sandboxCapabilityNote/);
  assert.match(source, /command -v <tool>/);
  assert.match(source, /Get-Command <tool>/);
  assert.doesNotMatch(source, /sandbox commands:/);
  assert.doesNotMatch(source, /Baseline tools:/);
});

test('shell execution no longer probes or appends a tool availability manifest', async () => {
  const source = await readTools();
  assert.doesNotMatch(source, /resolveSandboxCapabilitySummary|sandboxCapabilities/);
});

test('the embedded ripgrep search path does not depend on sandbox capabilities', async () => {
  const source = await readTools();
  const searchStart = source.indexOf('async function runRipgrepSearch');
  const searchEnd = source.indexOf('async function builtinGrep');
  assert.ok(searchStart >= 0, 'runRipgrepSearch should exist');
  assert.ok(searchEnd >= searchStart, 'runRipgrepSearch should precede builtinGrep');
  const searchBlock = source.slice(searchStart, searchEnd);
  assert.doesNotMatch(searchBlock, /sandboxCapabilities|sandboxCapabilityNote|SANDBOX_CAPABILITY_COMMANDS/);
});

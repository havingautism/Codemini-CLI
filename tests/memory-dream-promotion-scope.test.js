import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { runDreamConsolidation } from '../src/core/dream-consolidate.js';
import { captureToInbox, listInbox, listMemories, rememberMemory } from '../src/core/memory-store.js';
import { withMemoryEnv } from './helpers/memory-env.js';

async function withModel(reply, task) {
  const server = http.createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    const content = await reply(body);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    return await task({
      sdk: { provider: 'openai-compatible' },
      gateway: { base_url: `http://127.0.0.1:${server.address().port}/v1`, api_key: 'test' },
      model: { name: 'test-model' },
      ui: { reply_language: 'en' }
    });
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
}

const isInboxEval = (body) => /Evaluate these/.test(body.messages.at(-1).content);
const idsIn = (body) => [...body.messages.at(-1).content.matchAll(/"id": "([^"]+)"/g)].map((m) => m[1]);
const noMaintenance = JSON.stringify({ promotions: [], staleness: [], consolidations: [], archives: [] });

test('a keep without a scope stays in the entry scope instead of leaking to global', async () => {
  await withMemoryEnv(async (dir) => {
    await captureToInbox({ scope: 'project', type: 'convention', summary: 'Build output goes to dist-web', details: 'Build output goes to dist-web', projectDir: dir });
    await withModel((body) => (isInboxEval(body)
      ? JSON.stringify({ results: idsIn(body).map((id) => ({ id, action: 'keep', kind: 'convention', content: 'Build output goes to dist-web', summary: 'dist-web output' })) })
      : noMaintenance), (config) => runDreamConsolidation({ workspaceRoot: dir, writeAudit: false, config }));
    assert.equal((await listMemories({ scope: 'global', workspaceRoot: dir })).length, 0, 'nothing leaked to global');
    assert.equal((await listMemories({ scope: 'project', workspaceRoot: dir })).length, 1);
  });
});

test('an inbox entry is not "already known" just because its summary is a substring of another memory', async () => {
  await withMemoryEnv(async (dir) => {
    await rememberMemory({ scope: 'project', kind: 'convention', content: 'Never use pnpm in CI; the runners only have npm.', workspaceRoot: dir });
    await captureToInbox({ scope: 'project', type: 'convention', summary: 'use pnpm', details: 'Locally the team decided to use pnpm.', projectDir: dir });
    const report = await withModel((body) => (isInboxEval(body)
      ? JSON.stringify({ results: idsIn(body).map((id) => ({ id, action: 'keep', scope: 'project', kind: 'convention', content: 'Locally use pnpm.', summary: 'use pnpm locally' })) })
      : noMaintenance), (config) => runDreamConsolidation({ workspaceRoot: dir, writeAudit: false, config }));
    assert.ok(!report.rejections.some((item) => item.reason === 'already-known'));
    assert.equal(report.promotions.length, 1);
  });
});


test('Dream does not re-promote a memory the user forgot', async () => {
  const { forgetMemory } = await import('../src/core/memory-store.js');
  await withMemoryEnv(async (dir) => {
    const saved = await rememberMemory({ scope: 'project', kind: 'convention', content: 'Deploy with the blue-green script', summary: 'blue-green deploy', semanticKey: 'deploy-method', workspaceRoot: dir });
    await captureToInbox({ scope: 'project', type: 'convention', summary: 'blue-green deploy', details: 'Deploy with the blue-green script', semanticKey: 'deploy-method', projectDir: dir });
    await forgetMemory({ scope: 'project', id: saved.id, workspaceRoot: dir });
    const report = await withModel((body) => (isInboxEval(body)
      ? JSON.stringify({ results: idsIn(body).map((id) => ({ id, action: 'keep', scope: 'project', kind: 'convention', content: 'Deploy using the blue-green script.', summary: 'blue-green deploy' })) })
      : noMaintenance), (config) => runDreamConsolidation({ workspaceRoot: dir, writeAudit: false, config }));
    assert.deepEqual(await listMemories({ scope: 'project', workspaceRoot: dir }), []);
    assert.ok(report.rejections.some((item) => item.reason === 'previously-forgotten'));
    assert.equal((await listInbox({})).length, 0, 'entry archived, not retried forever');
  });
});

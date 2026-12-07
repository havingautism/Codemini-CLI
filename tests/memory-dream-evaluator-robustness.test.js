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

test('Dream accepts fenced JSON from the evaluator instead of discarding the whole inbox', async () => {
  await withMemoryEnv(async (dir) => {
    await captureToInbox({ scope: 'project', type: 'convention', summary: 'Run npm test before handoff', details: 'Run npm test before handoff', projectDir: dir });
    await withModel((body) => (isInboxEval(body)
      ? '```json\n' + JSON.stringify({ results: idsIn(body).map((id) => ({ id, action: 'keep', scope: 'project', kind: 'convention', content: 'Run npm test before handoff', summary: 'npm test before handoff' })) }) + '\n```'
      : noMaintenance), (config) => runDreamConsolidation({ workspaceRoot: dir, writeAudit: false, config }));
    const project = await listMemories({ scope: 'project', workspaceRoot: dir });
    assert.ok(project.some((item) => /npm test before handoff/.test(item.content)), 'promoted');
  });
});

test('an unparsable evaluator reply keeps inbox entries for the next Dream', async () => {
  await withMemoryEnv(async (dir) => {
    await captureToInbox({ scope: 'project', type: 'convention', summary: 'Use pnpm workspaces', details: 'Use pnpm workspaces', projectDir: dir });
    const report = await withModel((body) => (isInboxEval(body) ? 'Sorry, I cannot help with that.' : noMaintenance),
      (config) => runDreamConsolidation({ workspaceRoot: dir, writeAudit: false, config }));
    assert.equal(report.archives.length, 0);
    assert.equal((await listInbox({})).length, 1, 'entry still waits in the inbox');
  });
});

test('an unparsable maintenance reply does not mark the bucket maintained', async () => {
  const { getMemoryBucketMaintenance } = await import('../src/core/memory-store.js');
  await withMemoryEnv(async (dir) => {
    await rememberMemory({ scope: 'project', kind: 'lesson', content: 'npm test checks the runtime.', workspaceRoot: dir });
    const report = await withModel(() => 'I would merge some of these.', (config) => runDreamConsolidation({ scope: 'project', workspaceRoot: dir, writeAudit: false, config }));
    assert.match(report.maintenance[0].reason || '', /maintenance-error/);
    assert.equal((await getMemoryBucketMaintenance({ scope: 'project', workspaceRoot: dir })).fresh, false);
  });
});

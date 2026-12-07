import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createChatRuntime, toOpenAIMessages } from '../src/core/chat-runtime.js';
import { initializeProjectIndex } from '../src/core/project-index.js';
import { rememberMemory } from '../src/core/memory-store.js';
import { closeSqliteDatabasesForTests } from '../src/core/sqlite-database.js';
import { createSession, loadSession } from '../src/core/session-store.js';
import { buildDefaultSystemPrompt } from '../src/core/default-system-prompt.js';
import { saveConfig } from '../src/core/config-store.js';

async function withRuntime(task, mode = 'normal', indexed = false, fullPrompt = false) {
  closeSqliteDatabasesForTests();
  const previous = process.env.CODEMINI_GLOBAL_DIR;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codemini-memory-cache-'));
  process.env.CODEMINI_GLOBAL_DIR = dir;
  const bodies = [];
  let respond = ({ body }) => body.stream
    ? 'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
    : JSON.stringify({ choices: [{ message: { content: 'Fixture title' } }] });
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    bodies.push(JSON.parse(raw));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(await respond({ body: bodies.at(-1), bodies }));
  });
  const blockedFetchPorts = new Set([2049, 3659, 4045, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6697, 10080]);
  do {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    if (!blockedFetchPorts.has(server.address().port)) break;
    await new Promise((resolve) => server.close(resolve));
  } while (true);
  try {
    const port = server.address().port;
    const config = {
      sdk: { provider: 'openai-compatible' },
      gateway: { base_url: `http://127.0.0.1:${port}/v1`, api_key: 'test', max_retries: 0 },
      model: { name: 'test-model', reasoning_enabled: false, reasoning_effort: 'off' },
      context: { project_context_enabled: false, project_instructions_enabled: false },
      execution: { mode, approval_mode: 'auto' },
      memory: {
        engine: 'legacy',
        enabled: true,
        bootstrap: { enabled: true },
        retrieval: { enabled: false },
        experience: { enabled: false },
        writeback: { enabled: false },
        background_review: { enabled: false },
      },
      ui: { language: 'en', reply_language: 'en' },
      soul: { preset: 'default' },
    };
    if (indexed) {
      await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'fixture', type: 'module' }));
      await fs.writeFile(path.join(dir, 'index.js'), 'export const example = 1;');
      await fs.writeFile(path.join(dir, 'sandbox-policy.js'), 'export const sandbox = true;');
      await initializeProjectIndex(dir);
    }
    if (fullPrompt) {
      config.sandbox = { enabled: false };
      config.soul = { coding: 'Default', daily: 'Soft' };
    }
    const session = await createSession(dir);
    const runtime = await createChatRuntime({
      session, config, model: 'test-model', workspaceRoot: dir,
      systemPrompt: fullPrompt ? buildDefaultSystemPrompt(config, { workspaceRoot: dir }) : 'stable',
      systemPromptFactory: fullPrompt
        ? (nextConfig, { executionMode }) => buildDefaultSystemPrompt(nextConfig, { workspaceRoot: dir, executionMode })
        : undefined,
    });
    await task({
      dir,
      bodies,
      runtime,
      config,
      session,
      setResponder: (next) => { respond = next; },
    });
    await runtime.dispose?.();
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    closeSqliteDatabasesForTests();
    if (previous === undefined) delete process.env.CODEMINI_GLOBAL_DIR;
    else process.env.CODEMINI_GLOBAL_DIR = previous;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  }
}

for (const mode of ['normal', 'code']) {
  test(`${mode} final model requests keep mode and base rules single and cacheable`, async () => {
    await withRuntime(async ({ bodies, runtime, config, dir }) => {
      config.context.project_instructions_enabled = true;
      await fs.writeFile(path.join(dir, 'AGENTS.md'), 'Unique project contract fixture.');
      await rememberMemory({
        scope: 'project', family: 'repo', kind: 'convention',
        content: 'Unique stable memory fixture.', workspaceRoot: dir, config,
      });
      await runtime.submitMessage({ text: 'explain this project' });
      await runtime.submitMessage({ text: 'continue explaining' });
      assert.equal(bodies.length, 2);
      const system = bodies[0].messages.find((message) => message.role === 'system').content;
      assert.equal(bodies[1].messages.find((message) => message.role === 'system').content, system);
      for (const marker of ['Execution Mode:', '# Tool discipline', '[Reply language]', 'Unique project contract fixture.']) {
        assert.equal(system.split(marker).length - 1, 1, marker);
      }
      // Daily uses the Soft soul; the bundled coding Default soul is omitted.
      assert.equal(system.split('[Soul guard]').length - 1, mode === 'code' ? 0 : 1);
      assert.match(system, /<relevant_memory>/);
      assert.ok(system.indexOf('[Reply language]') < system.indexOf('Unique project contract fixture.'));
      assert.ok(system.indexOf('Unique project contract fixture.') < system.indexOf('Execution Mode:'));
      assert.ok(system.indexOf('Execution Mode:') < system.indexOf('<relevant_memory>'));
      assert.ok(system.trimEnd().endsWith('</relevant_memory>'));
      if (mode === 'code') assert.match(system, /Implementation quality:/);
      else assert.doesNotMatch(system, /Implementation quality:|coding approach/);
    }, mode, false, true);
  });
}

test('base system prompt follows mode switches within one chat', async () => {
  await withRuntime(async ({ bodies, runtime, config }) => {
    await saveConfig(config);
    const send = async (text) => {
      const nextRequest = bodies.length;
      await runtime.submitMessage({ text });
      const request = bodies.slice(nextRequest).find((body) => body.stream);
      return request.messages.find((message) => message.role === 'system').content;
    };
    assert.match(await send('daily request'), /Tool: web_search\(/);
    assert.equal(await runtime.setExecutionMode('plan'), true);
    const coding = await send('coding request');
    assert.doesNotMatch(coding, /Tool: web_search\(/);
    assert.match(coding, /# Natural writing\nLead with the result/);
    assert.equal(await runtime.setExecutionMode('normal'), true);
    assert.match(await send('daily again'), /Tool: web_search\(/);
  }, 'normal', false, true);
});

test('bootstrap memory stays byte-identical for the lifetime of a session', async () => {
  await withRuntime(async ({ dir, bodies, runtime, config }) => {
    await rememberMemory({
      scope: 'project', family: 'repo', kind: 'convention',
      content: 'Run npm test before handoff.', workspaceRoot: dir, config,
    });
    await runtime.submitMessage({ text: 'first turn' });
    await rememberMemory({
      scope: 'project', family: 'repo', kind: 'convention',
      content: 'Do not edit generated files.', workspaceRoot: dir, config,
    });
    await runtime.submitMessage({ text: 'second turn' });
    assert.equal(bodies.length, 2);
    assert.equal(bodies[1].messages[0].content, bodies[0].messages[0].content);
  });
});

for (const mode of ['normal', 'code']) {
  test(`${mode} excludes saved bootstrap memory while memory is disabled`, async () => {
    await withRuntime(async ({ dir, bodies, runtime, config }) => {
      await rememberMemory({
        scope: 'project', family: 'repo', kind: 'convention',
        content: 'Private bootstrap marker.', workspaceRoot: dir, config,
      });
      // The first turn can load config asynchronously to generate a title.
      await saveConfig(config);
      await runtime.submitMessage({ text: 'first turn' });
      config.memory.enabled = false;
      await saveConfig(config);
      await runtime.reloadConfig();
      await runtime.submitMessage({ text: 'second turn' });
      config.memory.enabled = true;
      config.memory.bootstrap.enabled = false;
      await saveConfig(config);
      await runtime.reloadConfig();
      await runtime.submitMessage({ text: 'third turn' });
      config.memory.bootstrap.enabled = true;
      await saveConfig(config);
      await runtime.reloadConfig();
      await runtime.submitMessage({ text: 'fourth turn' });

      const systems = bodies.filter((body) => body.stream)
        .map((body) => body.messages.find((message) => message.role === 'system').content);
      assert.equal(systems.length, 4);
      assert.match(systems[0], /Private bootstrap marker/);
      assert.match(systems[0], /Use save_memory for explicit requests/);
      assert.doesNotMatch(systems[1], /Private bootstrap marker|<relevant_memory>|Use save_memory for explicit requests/);
      assert.doesNotMatch(systems[2], /Private bootstrap marker|<relevant_memory>/);
      assert.equal(systems[3], systems[0]);
    }, mode, false, true);
  });
}

test('file-expanded user content remains byte-identical in later requests', async () => {
  await withRuntime(async ({ bodies, runtime }) => {
    await runtime.submitMessage({ text: 'inspect @file', modelText: 'expanded file contents' });
    await runtime.submitMessage({ text: 'continue' });
    const firstTurn = bodies[0].messages.find((message) => message.role === 'user');
    const historical = bodies[1].messages.find((message) => message.role === 'user');
    assert.deepEqual(historical.content, firstTurn.content);
  });
});

test('image content blocks remain byte-identical in later requests and session reloads', async () => {
  await withRuntime(async ({ bodies, runtime, session }) => {
    const modelImages = [{ mime: 'image/png', data: 'aW1hZ2U=' }];
    await runtime.submitMessage({ text: 'inspect this image', modelImages });
    const stored = await loadSession(session.id);
    assert.deepEqual(stored.messages.find((message) => message.role === 'user')?.model_images, modelImages);

    await runtime.submitMessage({ text: 'continue' });
    const current = bodies[0].messages.find((message) => message.role === 'user');
    const historical = bodies[1].messages.find((message) => message.role === 'user');
    assert.deepEqual(historical.content, current.content);
    assert.equal(historical.content[1].image_url.url, 'data:image/png;base64,aW1hZ2U=');
  });
});

test('deferred tool activation remains visible on the next turn and after session reload', async () => {
  await withRuntime(async ({ bodies, runtime, session, config, setResponder }) => {
    config.context.prompt_request_audit = true;
    setResponder(({ bodies: requests }) => requests.length === 1
      ? [
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"search-1","function":{"name":"tool_search","arguments":"{\\"query\\":\\"web_fetch\\"}"}}]},"finish_reason":"tool_calls"}]}',
          '',
          'data: [DONE]',
          '',
        ].join('\n')
      : 'data: {"choices":[{"delta":{"content":"Loaded web_fetch and verified that the deferred schema is available for this session."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');

    await runtime.submitMessage({ text: 'load web_fetch' });
    assert.equal(bodies.length, 2);
    assert.equal(bodies[0].tools.some((tool) => tool.function.name === 'web_fetch'), false);
    assert.equal(bodies[1].tools.some((tool) => tool.function.name === 'web_fetch'), true);

    await runtime.submitMessage({ text: 'use it again' });
    assert.equal(bodies.length, 3);
    assert.equal(bodies[2].tools.some((tool) => tool.function.name === 'web_fetch'), true);
    assert.deepEqual(runtime.getSessionMessages().length > 0, true);
    const stored = await loadSession(session.id);
    assert.deepEqual(stored.activatedToolNames, ['web_fetch']);
    assert.equal(stored.promptRequestSnapshot.promptRevision, 2);
    assert.equal(stored.promptRequestSnapshot.toolCount, bodies[2].tools.length);
  });
});


test('coding turns send the main request directly without a route judge', async () => {
  await withRuntime(async ({ bodies, runtime }) => {
    for (const text of ['继续', '改一个按钮文案', '解释刚才的结果']) {
      const before = bodies.length;
      const events = [];
      await runtime.submitMessage({ text }, (event) => events.push(event));
      assert.equal(bodies.length - before, 1, text);
      assert.equal(events.some((event) => event.type === 'routing:graph'), false);
      assert.doesNotMatch(JSON.stringify(bodies.at(-1).messages), /semantic judge|<coding_harness/);
    }
  }, 'plan');
});


test('request auditing is opt-in and normal usage remains available', async () => {
  await withRuntime(async ({ runtime, session, config }) => {
    const events = [];
    await runtime.submitMessage({ text: 'hello' }, (event) => events.push(event));
    assert.equal(events.some((event) => event.type === 'prompt:request_audit'), false);
    assert.equal((await loadSession(session.id)).promptRequestSnapshot == null, true);
    config.context.prompt_request_audit = true;
    await runtime.submitMessage({ text: 'continue' }, (event) => events.push(event));
    assert.equal(events.some((event) => event.type === 'prompt:request_audit'), true);
    assert.ok((await loadSession(session.id)).promptRequestSnapshot);
  });
});

test('an unchanged request prefix can have unreported, zero, or positive cache usage', async () => {
  await withRuntime(async ({ runtime, config, bodies, setResponder }) => {
    config.context.prompt_request_audit = true;
    await saveConfig(config);
    let cacheTokens;
    setResponder(({ body }) => {
      if (!body.stream) return JSON.stringify({ choices: [{ message: { content: 'Fixture title' } }] });
      const usage = { prompt_tokens: 20, completion_tokens: 1 };
      if (cacheTokens !== undefined) usage.prompt_tokens_details = { cached_tokens: cacheTokens };
      const response = { choices: [{ delta: { content: 'fixture answer' }, finish_reason: 'stop' }], usage };
      return `data: ${JSON.stringify(response)}\n\ndata: [DONE]\n\n`;
    });

    const events = [];
    for (const [index, cached] of [undefined, 0, 10].entries()) {
      cacheTokens = cached;
      await runtime.submitMessage({ text: `Fixture turn ${index + 1}` }, (event) => events.push(event));
    }
    const requests = bodies.filter((body) => body.stream);
    assert.equal(requests.length, 3);
    assert.ok(requests.every((body) => body.messages[0].content === requests[0].messages[0].content));
    assert.ok(requests.every((body) => JSON.stringify(body.tools) === JSON.stringify(requests[0].tools)));
    const audits = events.filter((event) => event.type === 'prompt:request_audit');
    assert.deepEqual(audits.map(({ details }) => details.promptRevision), [1, 1, 1]);
    const replies = runtime.getSessionMessages().filter((message) => message.role === 'assistant');
    assert.deepEqual(replies.map(({ usage }) => [usage?.cacheUsageStatus, usage?.cachedInputTokens]), [
      ['unreported', 0], ['reported', 0], ['reported', 10],
    ]);
  });
});

test('project navigation refreshes for a new indexed file and preserves earlier messages', async () => {
  await withRuntime(async ({ runtime, config, dir, bodies }) => {
    config.context.project_context_enabled = true;
    await runtime.submitMessage({ text: 'inspect index.js' });
    const first = bodies[0].messages.find((message) => message.role === 'user');
    assert.match(first.content, /<project_context>/);
    await runtime.submitMessage({ text: 'continue' });
    const users = bodies[1].messages.filter((message) => message.role === 'user');
    assert.equal(users[0].content, first.content);
    assert.doesNotMatch(users.at(-1).content, /<project_context>/);
    await runtime.submitMessage({ text: 'inspect sandbox-policy.js' });
    const refreshed = bodies.findLast((body) => body.messages.filter((message) => message.role === 'user').length === 3);
    const refreshedUsers = refreshed.messages.filter((message) => message.role === 'user');
    assert.equal(refreshedUsers[0].content, first.content);
    assert.match(refreshedUsers[2].content, /<project_context>\n- relevant_files:\n  - sandbox-policy\.js/);
  }, 'normal', true);
});

test('sqlite memory engine: frozen L0 stays byte-identical; edits ride in the tail; deletes rebuild', async () => {
  const { getRuntimeMemoryEngine } = await import('../src/core/memory/runtime.js');
  const { closeRuntimeMemoryEngines } = await import('../src/core/memory/index.js');
  await withRuntime(async ({ dir, bodies, runtime, config }) => {
    config.memory.engine = 'sqlite';
    config.memory.sqlite = { auto_migrate: false };
    try {
      const engine = getRuntimeMemoryEngine({ config, workspaceRoot: dir });
      const pinned = engine.writer.save({ scope: engine.scopes.user, layer: 'L0', content: 'Answer with the conclusion first.' });
      const systemOf = (body) => body.messages.find((message) => message.role === 'system').content;
      const toolNames = (body) => (body.tools || []).map((tool) => tool.function?.name || tool.name);

      await runtime.submitMessage({ text: 'first turn' });
      const first = systemOf(bodies.at(-1));
      assert.match(first, /<core_memory>[\s\S]*Answer with the conclusion first\./);
      assert.ok(toolNames(bodies.at(-1)).includes('memory_search'));
      assert.ok(!toolNames(bodies.at(-1)).includes('search_memory'));

      // New L0 facts do not disturb the frozen prefix.
      engine.writer.save({ scope: engine.scopes.user, layer: 'L0', content: 'Use pnpm for installs.' });
      await runtime.submitMessage({ text: 'second turn' });
      assert.equal(systemOf(bodies.at(-1)), first);
      assert.equal(JSON.stringify(bodies.at(-1).tools), JSON.stringify(bodies[0].tools));

      // An edit keeps the prefix and adds a correction to the volatile tail.
      engine.writer.update({ factId: pinned.factId, expectedRevision: pinned.revision, content: 'Answer with the conclusion first, then evidence.' });
      await runtime.submitMessage({ text: 'third turn' });
      assert.equal(systemOf(bodies.at(-1)), first);
      const userTail = JSON.stringify(bodies.at(-1).messages.filter((message) => message.role === 'user'));
      assert.match(userTail, /memory_corrections[\s\S]*then evidence/);

      // A delete must leave the cached prefix on the very next request.
      engine.writer.remove({ factId: pinned.factId });
      await runtime.submitMessage({ text: 'fourth turn' });
      const rebuilt = systemOf(bodies.at(-1));
      assert.notEqual(rebuilt, first);
      assert.doesNotMatch(rebuilt, /conclusion first/);
      assert.match(rebuilt, /Use pnpm for installs\./);
      await runtime.submitMessage({ text: 'fifth turn' });
      assert.equal(systemOf(bodies.at(-1)), rebuilt);
    } finally {
      closeRuntimeMemoryEngines();
    }
  }, 'normal', false, true);
});

test('legacy engine: turn-retrieved memory reaches the model request', async () => {
  await withRuntime(async ({ dir, bodies, runtime, config }) => {
    config.memory.retrieval = { enabled: true, turn_limit: 5, min_score: 0 };
    await rememberMemory({
      scope: 'global', kind: 'lesson', family: 'coding',
      content: 'Use node instead of pnpm exec tsx in this repo', summary: 'node not tsx',
      workspaceRoot: dir, config,
    });
    await runtime.submitMessage({ text: 'run the tsx migration' });
    const userTurns = JSON.stringify(bodies.at(-1).messages.filter((message) => message.role === 'user'));
    assert.match(userTurns, /retrieved_memory[\s\S]*node not tsx|node instead of pnpm exec tsx/);
    // The system prefix stays free of per-turn recall.
    const system = bodies.at(-1).messages.find((message) => message.role === 'system').content;
    assert.doesNotMatch(system, /retrieved_memory/);
    await runtime.submitMessage({ text: 'thanks, continue' });
    const firstUser = bodies.at(-1).messages.find((message) => message.role === 'user').content;
    assert.match(firstUser, /run the tsx migration/);
    assert.doesNotMatch(firstUser, /retrieved_memory|node not tsx/);
  });
});

test('sqlite engine: relevant L1 memory is recalled into the turn tail every turn, honoring revokes', async () => {
  const { getRuntimeMemoryEngine } = await import('../src/core/memory/runtime.js');
  const { closeRuntimeMemoryEngines } = await import('../src/core/memory/index.js');
  await withRuntime(async ({ dir, bodies, runtime, config }) => {
    config.memory.engine = 'sqlite';
    config.memory.sqlite = { auto_migrate: false };
    config.memory.retrieval = { enabled: true, turn_top_k: 5, max_tokens: 400 };
    try {
      const engine = getRuntimeMemoryEngine({ config, workspaceRoot: dir });
      engine.writer.save({ scope: engine.scopes.project, category: 'domain', content: 'Unit tests run with `pnpm test:unit`.' });
      engine.writer.save({ scope: engine.scopes.user, layer: 'L0', content: 'Call the user Captain.' });
      await engine.worker.drain(); // FTS rows are written by the index job
      const systemOf = (body) => body.messages.find((message) => message.role === 'system').content;
      const lastUser = (body) => JSON.stringify(body.messages.filter((message) => message.role === 'user').at(-1));

      await runtime.submitMessage({ text: 'How do I run the unit tests?' });
      const first = systemOf(bodies.at(-1));
      assert.match(lastUser(bodies.at(-1)), /retrieved_memory[\s\S]*\(this project\) Unit tests run with `pnpm test:unit`/);
      assert.doesNotMatch(lastUser(bodies.at(-1)), /Captain/, 'L0 facts are not repeated in the tail');

      engine.writer.revokePurpose({ scope: engine.scopes.project, purpose: 'retrieval' });
      await runtime.submitMessage({ text: 'And the unit tests again?' });
      assert.doesNotMatch(JSON.stringify(bodies.at(-1).messages), /pnpm test:unit/);
      assert.equal(systemOf(bodies.at(-1)), first, 'recall never touches the cached prefix');
    } finally {
      closeRuntimeMemoryEngines();
    }
  }, 'normal', false, true);
});

test('historical user prompts shed generated memory while keeping task text', () => {
  const recall = '<retrieved_memory>\nStored memories that may be relevant (cite the id if you use one).\n- old recall\n</retrieved_memory>';
  const correction = '<memory_corrections>\nThese entries supersede the same ids in <core_memory>:\n- old correction\n</memory_corrections>';
  const task = `<task>\nUser text includes literal tags:\n\n${recall}\n</task>`;
  const [wrapped, raw] = toOpenAIMessages([
    { role: 'user', content: 'raw', model_content: `<runtime>\ncontext\n</runtime>\n\n${correction}\n\n${recall}\n\n${task}` },
    { role: 'user', content: `${correction}\n\n${recall}\n\noriginal input` },
  ]);
  assert.equal(wrapped.content, `<runtime>\ncontext\n</runtime>\n\n${task}`);
  assert.equal(raw.content, 'original input');
});

test('switching between engines replaces the frozen snapshot of the other engine', async () => {
  const { getRuntimeMemoryEngine } = await import('../src/core/memory/runtime.js');
  const { closeRuntimeMemoryEngines } = await import('../src/core/memory/index.js');
  await withRuntime(async ({ dir, bodies, runtime, config }) => {
    await rememberMemory({
      scope: 'project', kind: 'convention', content: 'Legacy-only snapshot marker.', workspaceRoot: dir, config,
    });
    const system = () => bodies.at(-1).messages.find((message) => message.role === 'system').content;
    await runtime.submitMessage({ text: 'Explain this project.' });
    assert.match(system(), /Legacy-only snapshot marker/);
    config.memory.engine = 'sqlite';
    config.memory.sqlite = { auto_migrate: false };
    await saveConfig(config);
    try {
      const engine = getRuntimeMemoryEngine({ config, workspaceRoot: dir });
      engine.writer.save({ scope: engine.scopes.user, layer: 'L0', content: 'SQLite-only snapshot marker.' });
      await runtime.submitMessage({ text: 'Tell me more.' });
      assert.match(system(), /SQLite-only snapshot marker/);
      assert.doesNotMatch(system(), /Legacy-only snapshot marker/);
      config.memory.engine = 'legacy';
      await saveConfig(config);
      await runtime.submitMessage({ text: 'Continue.' });
      assert.match(system(), /Legacy-only snapshot marker/);
      assert.doesNotMatch(system(), /SQLite-only snapshot marker/);
    } finally {
      closeRuntimeMemoryEngines();
    }
  });
});


const MEMORY_TOOL_NAMES = [
  'save_memory', 'forget_memory', 'list_memory', 'search_memory', 'dream_consolidate',
  'memory_search', 'memory_read', 'session_search',
];
const toolNamesOf = (body) => (body.tools || []).map((tool) => tool.function?.name || tool.name);
const systemOf = (body) => body.messages.find((message) => message.role === 'system').content;
const hasMemoryTool = (body) => toolNamesOf(body).some((name) => MEMORY_TOOL_NAMES.includes(name));
const hasMemoryText = (text) => /<core_memory>|<relevant_memory>|<retrieved_memory>|<memory_corrections>|Use save_memory |Memory: <core_memory>/.test(text);

test('memory.enabled=false means no memory tools and no memory text for both engines', async () => {
  const { getRuntimeMemoryEngine } = await import('../src/core/memory/runtime.js');
  const { closeRuntimeMemoryEngines } = await import('../src/core/memory/index.js');
  for (const engine of ['legacy', 'sqlite']) {
    await withRuntime(async ({ dir, bodies, runtime, config }) => {
      try {
        config.memory.engine = engine;
        config.memory.sqlite = { ...(config.memory.sqlite || {}), auto_migrate: false };
        if (engine === 'legacy') {
          await rememberMemory({
            scope: 'project', family: 'repo', kind: 'convention',
            content: 'Hidden while memory is off.', workspaceRoot: dir, config,
          });
        } else {
          const seed = getRuntimeMemoryEngine({
            config: { ...config, memory: { ...config.memory, enabled: true, engine: 'sqlite' } },
            workspaceRoot: dir,
          });
          seed.writer.save({ scope: seed.scopes.user, layer: 'L0', content: 'Hidden while memory is off.' });
        }
        config.memory.enabled = false;
        await saveConfig(config);
        await runtime.reloadConfig();
        await runtime.submitMessage({ text: 'first turn' });
        const body = bodies.filter((item) => item.stream).at(-1);
        const system = systemOf(body);
        assert.equal(hasMemoryTool(body), false, `${engine}: no memory tools`);
        assert.equal(hasMemoryText(system), false, `${engine}: no memory text in the system prompt`);
        assert.doesNotMatch(JSON.stringify(body.messages), /Hidden while memory is off/);
        await runtime.submitMessage({ text: 'second turn' });
        const again = bodies.filter((item) => item.stream).at(-1);
        assert.equal(systemOf(again), system, `${engine}: prompt stays byte-identical when nothing changes`);
        assert.equal(JSON.stringify(toolNamesOf(again)), JSON.stringify(toolNamesOf(body)));
      } finally {
        if (engine === 'sqlite') closeRuntimeMemoryEngines();
      }
    }, 'normal', false, true);
  }
});

test('sqlite still injects L0 when memory.bootstrap.enabled is false', async () => {
  const { getRuntimeMemoryEngine } = await import('../src/core/memory/runtime.js');
  const { closeRuntimeMemoryEngines } = await import('../src/core/memory/index.js');
  await withRuntime(async ({ dir, bodies, runtime, config }) => {
    config.memory.engine = 'sqlite';
    config.memory.sqlite = { auto_migrate: false };
    config.memory.bootstrap.enabled = false;
    config.memory.inject_on_session_start = false;
    try {
      const engine = getRuntimeMemoryEngine({ config, workspaceRoot: dir });
      engine.writer.save({ scope: engine.scopes.user, layer: 'L0', content: 'Answer with the conclusion first.' });
      await runtime.submitMessage({ text: 'first turn' });
      const firstBody = bodies.filter((item) => item.stream).at(-1);
      const first = systemOf(firstBody);
      assert.match(first, /<core_memory>[\s\S]*Answer with the conclusion first\./);
      assert.match(first, /Memory: <core_memory>/);
      assert.ok(toolNamesOf(firstBody).includes('memory_search'));
      await runtime.submitMessage({ text: 'second turn' });
      assert.equal(systemOf(bodies.filter((item) => item.stream).at(-1)), first);
    } finally {
      closeRuntimeMemoryEngines();
    }
  }, 'normal', false, true);
});

test('legacy still suppresses bootstrap when memory.bootstrap.enabled is false', async () => {
  await withRuntime(async ({ dir, bodies, runtime, config }) => {
    await rememberMemory({
      scope: 'project', family: 'repo', kind: 'convention',
      content: 'Legacy bootstrap marker should stay out.', workspaceRoot: dir, config,
    });
    config.memory.bootstrap.enabled = false;
    await saveConfig(config);
    await runtime.reloadConfig();
    await runtime.submitMessage({ text: 'first turn' });
    const body = bodies.filter((item) => item.stream).at(-1);
    const system = systemOf(body);
    assert.doesNotMatch(system, /Legacy bootstrap marker should stay out|<relevant_memory>/);
    assert.match(system, /Use save_memory for explicit requests/);
    await runtime.submitMessage({ text: 'second turn' });
    assert.equal(systemOf(bodies.filter((item) => item.stream).at(-1)), system);
  }, 'normal', false, true);
});

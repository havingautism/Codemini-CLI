import test from 'node:test';
import assert from 'node:assert/strict';

import { createToolRuntime, DOOM_LOOP_THRESHOLD, toolCallSignature } from '../src/core/tool-runtime.js';
import { runAgentLoop, resolveDoomLoopPolicy } from '../src/core/agent-loop.js';

function runtimeWithCounter(runs) {
  return createToolRuntime({
    definitions: [{
      type: 'function',
      function: { name: 'probe', parameters: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] } },
    }],
    handlers: { probe: async (args) => { runs.push(args.q); return { ok: false, output: 'same failure' }; } },
  });
}

const probe = (id, q = 'x') => ({ text: '', finishReason: 'tool_calls', toolCalls: [{ id, name: 'probe', arguments: JSON.stringify({ q }) }] });

async function loop({ responses, runs, ...options }) {
  const events = [];
  let i = 0;
  const result = await runAgentLoop({
    systemPrompt: 't', userPrompt: 'go', model: 'm', toolRuntime: runtimeWithCounter(runs),
    skipAnalysisNudge: true, config: { memory: { enabled: false }, ...(options.config || {}) },
    approvalMode: options.approvalMode || 'full_access',
    requestToolApproval: options.requestToolApproval,
    requestCompletion: async () => responses[i++] ?? { text: 'done', toolCalls: [] },
    onEvent: (event) => events.push(event),
  });
  return { result, events, requests: i };
}

test('signature ignores key order and internal keys; threshold is 3', () => {
  assert.equal(DOOM_LOOP_THRESHOLD, 3);
  assert.equal(toolCallSignature('probe', { a: 1, b: 2 }), toolCallSignature('probe', { b: 2, a: 1, _raw: 'x' }));
  assert.notEqual(toolCallSignature('probe', { a: 1 }), toolCallSignature('probe', { a: 2 }));
  assert.equal(resolveDoomLoopPolicy({}), 'ask');
  assert.equal(resolveDoomLoopPolicy({ execution: { doom_loop: 'DENY' } }), 'deny');
  assert.equal(resolveDoomLoopPolicy({ execution: { doom_loop: 'bogus' } }), 'ask');
});

test('runtime flags only the third consecutive identical call', () => {
  const runtime = runtimeWithCounter([]);
  const flags = ['a', 'b', 'c', 'd'].map((id) => runtime.beginModelResponse([{ id, name: 'probe', arguments: '{"q":"x"}' }]).calls[0]);
  assert.deepEqual(flags.map((c) => c.repeatCount), [1, 2, 3, 3]);
  assert.deepEqual(flags.map((c) => c.isDoomLoop), [false, false, true, true]);
  const other = runtime.beginModelResponse([{ id: 'e', name: 'probe', arguments: '{"q":"y"}' }]).calls[0];
  assert.equal(other.isDoomLoop, false);
  const after = runtime.beginModelResponse([{ id: 'f', name: 'probe', arguments: '{"q":"x"}' }]).calls[0];
  assert.equal(after.repeatCount, 1, 'a different call breaks the streak');
});

test('headless: the third identical call is refused and the model may change course', async () => {
  const runs = [];
  const { result, events } = await loop({
    runs, responses: [probe('1'), probe('2'), probe('3'), probe('4', 'other')],
  });
  assert.deepEqual(runs, ['x', 'x', 'other']);
  assert.equal(result.text, 'done');
  const refused = events.find((e) => e.type === 'tool:result' && e.id === '3');
  assert.match(refused.content, /DOOM_LOOP/);
  assert.ok(events.some((e) => e.type === 'tool:doom_loop' && e.action === 'block'));
});

test('headless: a second doom loop in the same run ends the loop', async () => {
  const runs = [];
  const { result, requests } = await loop({
    runs, responses: [probe('1'), probe('2'), probe('3'), probe('4'), probe('5')],
  });
  assert.deepEqual(runs, ['x', 'x']);
  assert.equal(requests, 4, 'no request after the stop');
  assert.equal(result.doomLoop?.reason, 'repeated');
  assert.match(result.text, /Stopped: probe/);
});

test('full_access still asks for doom_loop when a person can answer', async () => {
  const asked = [];
  const runs = [];
  await loop({
    runs, approvalMode: 'full_access', requestToolApproval: async (req) => { asked.push(req); return { approved: true }; },
    responses: [probe('1'), probe('2'), probe('3')],
  });
  assert.deepEqual(runs, ['x', 'x', 'x']);
  assert.equal(asked.filter((r) => r.approvalDetails?.doomLoop).length, 1);
});

test('interactive: approving runs the call and resets the streak', async () => {
  const runs = [];
  const asked = [];
  await loop({
    runs, approvalMode: 'auto',
    config: { execution: { always_allow_tools: ['probe'] } },
    requestToolApproval: async (req) => { asked.push(req); return { approved: true }; },
    responses: [probe('1'), probe('2'), probe('3'), probe('4')],
  });
  const doomAsks = asked.filter((r) => r.approvalDetails?.doomLoop);
  assert.equal(doomAsks.length, 1);
  assert.deepEqual(doomAsks[0].approvalDetails.doomLoop, { tool: 'probe', repeats: 3 });
  assert.deepEqual(runs, ['x', 'x', 'x', 'x']);
});

test('interactive: rejecting refuses the call and stops the loop (opencode RejectedError)', async () => {
  const runs = [];
  const { result, requests } = await loop({
    runs, approvalMode: 'review',
    requestToolApproval: async (req) => ({ approved: !req.approvalDetails?.doomLoop }),
    responses: [probe('1'), probe('2'), probe('3'), probe('4')],
  });
  assert.deepEqual(runs, ['x', 'x']);
  assert.equal(requests, 3);
  assert.equal(result.doomLoop?.reason, 'rejected');
});

test('policy allow disables the guard; deny refuses but never stops the loop', async () => {
  const allowRuns = [];
  await loop({ runs: allowRuns, config: { execution: { doom_loop: 'allow' } }, responses: [probe('1'), probe('2'), probe('3')] });
  assert.deepEqual(allowRuns, ['x', 'x', 'x']);
  const denyRuns = [];
  const { result } = await loop({
    runs: denyRuns, config: { execution: { doom_loop: 'deny' } },
    responses: [probe('1'), probe('2'), probe('3'), probe('4'), probe('5')],
  });
  assert.deepEqual(denyRuns, ['x', 'x']);
  assert.equal(result.text, 'done');
});

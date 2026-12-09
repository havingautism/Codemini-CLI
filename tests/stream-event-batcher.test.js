import test from 'node:test';
import assert from 'node:assert/strict';

import { createStreamEventBatcher } from '../codemini-web/client/src/lib/stream-event-batcher.js';

test('stream event batcher delivers the first delta immediately and merges the rest', () => {
  const handled = [];
  let scheduled;
  const batcher = createStreamEventBatcher({
    handleEvent: (event) => handled.push(event),
    schedule: (callback) => { scheduled = callback; return 1; },
    cancel: () => {},
  });

  batcher.push({ type: 'assistant:delta', sessionId: 's', messageId: 'm', text: 'a' });
  batcher.push({ type: 'assistant:delta', sessionId: 's', messageId: 'm', text: 'b' });
  batcher.push({ type: 'assistant:delta', sessionId: 's', messageId: 'm', text: 'c' });
  assert.deepEqual(handled.map((event) => event.text), ['a']);
  scheduled();

  assert.deepEqual(handled.map((event) => event.text), ['a', 'bc']);
});

test('non-delta events flush buffered text before preserving event order', () => {
  const handled = [];
  const batcher = createStreamEventBatcher({
    handleEvent: (event) => handled.push(event.text ?? event.type),
    schedule: () => 1,
    cancel: () => {},
  });

  batcher.push({ type: 'assistant:delta', sessionId: 's', messageId: 'm', text: 'a' });
  batcher.push({ type: 'assistant:delta', sessionId: 's', messageId: 'm', text: 'b' });
  assert.deepEqual(handled, ['a']);
  batcher.push({ type: 'tool:start', sessionId: 's', id: 'tool' });
  assert.deepEqual(handled, ['a', 'b', 'tool:start']);
});

test('reasoning, parallel sessions and restarted messages each deliver their first delta in order', () => {
  const handled = [];
  const batcher = createStreamEventBatcher({
    handleEvent: (event) => handled.push(event.text ?? event.type),
    schedule: () => 1,
    cancel: () => {},
  });
  const answer = { type: 'assistant:delta', sessionId: 's', messageId: 'm' };
  const reasoning = { ...answer, type: 'assistant:reasoning_delta' };
  batcher.push({ ...reasoning, text: 'think' });
  batcher.push({ ...reasoning, text: ' more' });
  batcher.push({ ...answer, text: 'reply' });
  batcher.push({ ...answer, text: ' more' });
  batcher.push({ ...answer, sessionId: 'parallel', text: 'other' });
  batcher.push({ type: 'submit:done', sessionId: 's' });
  batcher.push({ ...answer, text: 'restarted' });
  assert.deepEqual(handled, ['think', ' more', 'reply', ' more', 'other', 'submit:done', 'restarted']);
});

test('reasoning streams in batches and following tool and answer events wait for its paint', () => {
  const handled = [];
  let painted;
  const batcher = createStreamEventBatcher({
    handleEvent: (event) => handled.push(event.text ?? event.type),
    waitForReasoningPaint: (sessionId, release) => {
      assert.equal(sessionId, 's');
      painted = release;
    },
  });
  const event = { sessionId: 's', messageId: 'm' };
  batcher.push({ ...event, type: 'assistant:reasoning_delta', text: 'first' });
  assert.deepEqual(handled, ['first']);
  batcher.push({ ...event, type: 'assistant:reasoning_delta', text: ' last' });
  batcher.push({ ...event, type: 'tool:start' });
  batcher.push({ ...event, type: 'assistant:delta', text: 'reply' });
  assert.deepEqual(handled, ['first', ' last']);
  painted();
  assert.deepEqual(handled, ['first', ' last', 'tool:start', 'reply']);
});

test('approval flushes a pending paint wait without duplicating queued events', () => {
  const handled = [];
  let painted;
  const batcher = createStreamEventBatcher({
    handleEvent: (event) => handled.push(event.type),
    waitForReasoningPaint: (_, release) => { painted = release; },
  });
  const event = { sessionId: 's', messageId: 'm' };
  batcher.push({ ...event, type: 'assistant:reasoning_delta', text: 'thinking' });
  batcher.push({ ...event, type: 'tool:start' });
  batcher.push({ ...event, type: 'approval:request' });
  painted();
  assert.deepEqual(handled, ['assistant:reasoning_delta', 'tool:start', 'approval:request']);
});

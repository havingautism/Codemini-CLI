import test from 'node:test';
import assert from 'node:assert/strict';

import { reuseChatMessageRows } from '../codemini-web/client/src/lib/chat-message-rows.js';

test('streaming the last assistant message keeps the historical rows stable', () => {
  const question = { id: 'question', role: 'you' };
  const reply = { id: 'reply', role: 'general', segments: [] };
  const previous = [question, reply];
  const messages = [question, { ...reply, segments: [{ type: 'text', text: 'reply' }] }];

  assert.equal(reuseChatMessageRows(previous, messages, true), previous);
  assert.equal(reuseChatMessageRows(previous, messages, false), messages);
});

test('history edits, new rows and changed last-row visibility replace the cached rows', () => {
  const question = { id: 'question', role: 'you' };
  const reply = { id: 'reply', role: 'general' };
  const previous = [question, reply];

  for (const messages of [
    [{ ...question, text: 'edited' }, reply],
    [...previous, { id: 'divider', role: 'divider' }],
    [question, { ...reply, id: 'other' }],
    [question, { ...reply, role: 'you' }],
    [question, { ...reply, transientKey: 'waiting-response' }],
  ]) {
    assert.equal(reuseChatMessageRows(previous, messages, true), messages);
  }
});

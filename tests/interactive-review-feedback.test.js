import test from 'node:test';
import assert from 'node:assert/strict';
import { getBuiltinTools } from '../src/core/tools.js';
import { peekPendingApproval, resolvePendingApproval, takePendingApproval } from '../src/core/chat-runtime.js';
import { UserInputManager } from '../codemini-web/lib/user-input-manager.js';

test('request_user_input offers an other answer for choice questions by default', async () => {
  let receivedRequest = null;
  const tools = getBuiltinTools({
    workspaceRoot: process.cwd(),
    config: {},
    requestUserInput: async (request) => {
      receivedRequest = request;
      return { status: 'skipped', answers: {} };
    },
  });

  try {
    await tools.handlers.request_user_input({
      questions: [{
        id: 'direction',
        label: 'Choose a direction',
        type: 'radio',
        options: [{ label: 'A', value: 'a' }],
      }],
    });
    assert.equal(receivedRequest.questions[0].allow_other, true);
  } finally {
    await tools.dispose();
  }
});

test('request_user_input accepts the compact DSH-style question shape', async () => {
  let receivedRequest = null;
  const tools = getBuiltinTools({
    workspaceRoot: process.cwd(),
    config: {},
    requestUserInput: async (request) => {
      receivedRequest = request;
      return { status: 'submitted', answers: { direction: 'a' } };
    },
  });

  try {
    await tools.handlers.request_user_input({
      questions: [{
        id: 'direction',
        question: 'Choose a direction',
        options: [{ label: 'A', description: 'Use the smallest change.' }],
      }],
    });
    assert.deepEqual(receivedRequest.questions[0], {
      id: 'direction',
      label: 'Choose a direction',
      type: 'radio',
      required: false,
      multiline: false,
      allow_other: true,
      options: [{ label: 'A', value: 'A', description: 'Use the smallest change.' }],
    });
  } finally {
    await tools.dispose();
  }
});

test('tool approval rejection preserves custom feedback for the agent loop', () => {
  let resolution = null;
  const state = {
    current: {
      id: 'approval-1',
      resolve(value) {
        resolution = value;
      },
    },
  };

  resolvePendingApproval(state, 'approval-1', {
    approved: false,
    reason: 'Use the existing helper instead.',
  });

  assert.deepEqual(resolution, {
    approved: false,
    always: false,
    reply: 'reject',
    reason: 'Use the existing helper instead.',
  });
});

test('pending approvals stay addressable when a second request arrives', () => {
  const resolutions = [];
  const state = { current: null, byId: new Map() };
  const first = {
    id: 'approval-a',
    resolve(value) { resolutions.push(['a', value]); },
  };
  const second = {
    id: 'approval-b',
    resolve(value) { resolutions.push(['b', value]); },
  };
  state.byId.set('approval-a', first);
  state.byId.set('approval-b', second);
  state.current = first;

  assert.equal(peekPendingApproval(state).id, 'approval-a');
  assert.equal(peekPendingApproval(state, 'approval-b').id, 'approval-b');
  takePendingApproval(state, 'approval-a').resolve({ approved: true });
  assert.equal(peekPendingApproval(state).id, 'approval-b');
  resolvePendingApproval(state, 'approval-b', { approved: false, reason: 'no' });
  assert.equal(peekPendingApproval(state), null);
  assert.deepEqual(resolutions, [
    ['a', { approved: true }],
    ['b', { approved: false, always: false, reply: 'reject', reason: 'no' }],
  ]);
});

test('user input manager preserves a global custom response', async () => {
  const manager = new UserInputManager();
  const responsePromise = manager.create('input-1', { title: 'Question' });

  assert.equal(manager.resolve('input-1', {
    status: 'submitted',
    answers: {},
    custom_response: '  Use SQLite and keep the API minimal.  ',
  }), true);

  assert.deepEqual(await responsePromise, {
    status: 'submitted',
    answers: {},
    custom_response: 'Use SQLite and keep the API minimal.',
  });
});

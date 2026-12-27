import test from 'node:test';
import assert from 'node:assert/strict';

import {
  FILE_PATH_ARG_TOOLS,
  getConversationToolOutput,
  getConversationToolRequest,
  getFileToolMeta,
  getTodoToolItems,
  getToolInspectSections,
  isConversationVisualToolCard,
} from '../codemini-web/client/src/lib/tool-card-display.js';

test('expanded requests use full arguments even when the header is abbreviated', () => {
  const command = 'node -e "' + 'x'.repeat(500) + '\nend"';
  const card = { name: 'powershell', arguments: JSON.stringify({ command }) };
  assert.equal(getConversationToolRequest(card, 'node ...'), command);
  const args = { command, timeout: 30, cwd: 'test' };
  assert.deepEqual(JSON.parse(getConversationToolRequest({ ...card, arguments: args })), args);
  assert.equal(getConversationToolRequest({ arguments: {} }, 'legacy'), 'legacy');
});

test('blocked results display identical feedback once without changing the original', () => {
  for (const key of ['review_feedback', 'user_feedback']) {
    const result = Object.freeze({ blocked: true, reason: 'denied', [key]: 'denied', guidance: 'stop' });
    const expected = { blocked: true, [key]: 'denied', guidance: 'stop' };
    assert.deepEqual(JSON.parse(getConversationToolOutput({ result })), expected);
    const sections = getToolInspectSections({ result: JSON.stringify(result) });
    assert.deepEqual(JSON.parse(sections[0].value), expected);
    assert.equal(result.reason, 'denied');
  }
  const result = { cancelled: true, reason: 'denied', user_feedback: 'different' };
  assert.deepEqual(JSON.parse(getConversationToolOutput({ result })), result);
});

test('file-path argument tools stay defined for conversation tool rows', () => {
  assert.equal(FILE_PATH_ARG_TOOLS.has('read'), true);
  assert.equal(FILE_PATH_ARG_TOOLS.has('edit'), true);
  assert.equal(FILE_PATH_ARG_TOOLS.has('run'), false);
});

test('conversation visual tools stay on the chat page, not trajectory inspect', () => {
  assert.equal(isConversationVisualToolCard({ name: 'request_user_input' }), true);
  assert.equal(isConversationVisualToolCard({ name: 'tasks' }), true);
  assert.equal(isConversationVisualToolCard({ name: 'update_todos' }), true);
  assert.equal(isConversationVisualToolCard({ name: 'read' }), false);
  assert.equal(isConversationVisualToolCard({ name: 'run' }), false);
});

test('todo tool items accept streamed arguments and structured results', () => {
  const fromArgs = getTodoToolItems(JSON.stringify({
    tasks: [
      { content: 'Inspect', activeForm: 'Inspecting', status: 'in_progress' },
      { content: 'Build', activeForm: 'Building', status: 'pending' },
    ],
  }));
  assert.deepEqual(fromArgs, [
    { content: 'Inspect', status: 'in_progress' },
    { content: 'Build', status: 'pending' },
  ]);

  assert.deepEqual(getTodoToolItems({}, { newTodos: [
    { content: 'Verify', status: 'completed' },
  ] }), [{ content: 'Verify', status: 'completed' }]);

  assert.deepEqual(
    getTodoToolItems({ tasks: [{ content: 'Summarize', status: 'pending' }] }),
    [{ content: 'Summarize', status: 'pending' }],
  );
});

test('delete tool preview keeps only the patch for its displayed file', () => {
  const firstPatch = [
    'diff --git a/keep.txt b/keep.txt',
    '--- a/keep.txt',
    '+++ b/keep.txt',
    '@@ -1 +1 @@',
    '-old',
    '+new',
  ].join('\n');
  const deletedPatch = [
    'diff --git a/delete.txt b/delete.txt',
    'deleted file mode 100644',
    '--- a/delete.txt',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-gone',
  ].join('\n');

  const meta = getFileToolMeta(
    'delete',
    { path: 'delete.txt' },
    {},
    '',
    null,
    null,
    [
      { path: 'keep.txt', diffPreview: firstPatch },
      { path: 'delete.txt', action: 'delete', diffPreview: deletedPatch },
    ],
  );

  assert.equal((meta.diffPreview.match(/^diff --git /gm) || []).length, 1);
  assert.equal(meta.path, 'delete.txt');
  assert.equal(meta.diffPreview, deletedPatch);
});

test('conversation tool cards expose result output without inspect sections', () => {
  const card = {
    name: 'glob',
    arguments: { pattern: '*.md' },
    summary: 'keys: pattern,matches,truncated,total,engine',
    result: '[glob: "*.md"]\nREADME.md',
  };

  assert.equal(getConversationToolOutput(card), '[glob: "*.md"]\nREADME.md');
  assert.deepEqual(
    getToolInspectSections(card).map((section) => section.label),
    ['Arguments', 'Summary', 'Result'],
  );
});

test('conversation file edits keep output on the preview, not a result dump', () => {
  const card = {
    name: 'edit',
    arguments: { path: 'a.js', old_text: 'a', new_text: 'b' },
    result: 'updated a.js',
  };

  assert.equal(getConversationToolOutput(card, { hasFilePreview: true }), '');
  assert.deepEqual(
    getToolInspectSections(card, { hasFilePreview: true }).map((section) => section.label),
    ['Arguments'],
  );
});

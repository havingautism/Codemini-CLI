import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FILE_CHANGE_OVERVIEW_LIMIT,
  canShowFileChangeUndo,
  fileChangeCountLabel,
  fileChangeDiffOptions,
  prepareFileChangeDiff,
  toolMetaToFileChangeDiff,
  resolveFileChangeSequenceAction,
  resolveFileChangePreviewLines,
  splitFileChangePath,
  unifiedPatchToPreviewLines,
  fileChangePage,
  fileTreeNodes,
} from '../codemini-web/client/src/lib/file-change-preview.js';

test('file change sequences collapse to their net action', () => {
  assert.equal(resolveFileChangeSequenceAction(['create', 'delete']), null);
  assert.equal(resolveFileChangeSequenceAction(['delete', 'create']), 'edit');
  assert.equal(resolveFileChangeSequenceAction(['create', 'edit']), 'create');
  assert.equal(resolveFileChangeSequenceAction(['create', 'delete', 'create']), 'create');
  assert.equal(resolveFileChangeSequenceAction(['edit', 'delete']), 'delete');
});

test('canShowFileChangeUndo depends on tracked history, not git status', () => {
  const dirty = {
    path: 'src/a.ts',
    changeSetId: 'cs-1',
    workspace: { dirty: true },
  };
  const clean = {
    path: 'src/a.ts',
    changeSetId: 'cs-1',
    workspace: { dirty: false },
  };
  assert.equal(canShowFileChangeUndo(dirty), true);
  assert.equal(canShowFileChangeUndo(clean), true);
  assert.equal(
    canShowFileChangeUndo({ ...dirty, workspace: { dirty: undefined } }),
    true,
  );
});

test('unifiedPatchToPreviewLines keeps context around comment-only additions', () => {
  const patch = [
    'diff --git a/lib/widgets/markdown_renderer.dart b/lib/widgets/markdown_renderer.dart',
    'index 111..222 100644',
    '--- a/lib/widgets/markdown_renderer.dart',
    '+++ b/lib/widgets/markdown_renderer.dart',
    '@@ -10,6 +10,7 @@ class MarkdownRenderer {',
    '   Widget build(BuildContext context) {',
    '+    // test comment',
    '     return const SizedBox();',
    '   }',
    ' }',
  ].join('\n');

  const lines = unifiedPatchToPreviewLines(patch);
  assert.equal(lines.length, 5);
  assert.deepEqual(lines[0], {
    type: 'context',
    marker: ' ',
    number: '10',
    oldNumber: '10',
    newNumber: '10',
    text: '  Widget build(BuildContext context) {',
  });
  assert.deepEqual(lines[1], {
    type: 'add',
    marker: '+',
    number: '11',
    oldNumber: '',
    newNumber: '11',
    text: '    // test comment',
  });
  assert.equal(lines[2].type, 'context');
  assert.equal(lines[2].text, '    return const SizedBox();');
  assert.equal(lines[3].type, 'context');
  assert.equal(lines[4].type, 'context');
});

test('resolveFileChangePreviewLines supports tool +N| format and unified patches', () => {
  assert.deepEqual(resolveFileChangePreviewLines('+12| // note'), [
    {
      type: 'add',
      marker: '+',
      number: '12',
      oldNumber: '',
      newNumber: '12',
      text: '// note',
    },
  ]);

  const unified = [
    'diff --git a/a.dart b/a.dart',
    '--- a/a.dart',
    '+++ b/a.dart',
    '@@ -1,2 +1,3 @@',
    ' line',
    '+// comment',
    ' end',
  ].join('\n');
  const lines = resolveFileChangePreviewLines(unified);
  assert.equal(lines.length, 3);
  assert.equal(lines[0].type, 'context');
  assert.equal(lines[1].type, 'add');
  assert.equal(lines[1].text, '// comment');
  assert.equal(lines[2].type, 'context');
});

test('unified replace shows both remove and add with surrounding context', () => {
  const patch = [
    'diff --git a/a.js b/a.js',
    '--- a/a.js',
    '+++ b/a.js',
    '@@ -1,3 +1,3 @@',
    ' keep',
    '-old',
    '+new',
    ' tail',
  ].join('\n');
  const lines = unifiedPatchToPreviewLines(patch);
  assert.deepEqual(
    lines.map((line) => [line.type, line.text]),
    [
      ['context', 'keep'],
      ['remove', 'old'],
      ['add', 'new'],
      ['context', 'tail'],
    ],
  );
});

test('unified parser keeps source lines that resemble file headers', () => {
  const patch = [
    'diff --git a/a.js b/a.js',
    '--- a/a.js',
    '+++ b/a.js',
    '@@ -4,2 +4,2 @@',
    ' keep',
    '--- old divider',
    '+++ new divider',
  ].join('\n');

  const lines = unifiedPatchToPreviewLines(patch);
  assert.deepEqual(
    lines.map((line) => [
      line.type,
      line.oldNumber,
      line.newNumber,
      line.marker,
      line.text,
    ]),
    [
      ['context', '4', '4', ' ', 'keep'],
      ['remove', '5', '', '-', '-- old divider'],
      ['add', '', '5', '+', '++ new divider'],
    ],
  );
});

test('overview pages five files at a time and clamps after changes disappear', () => {
  const changes = Array.from({ length: 11 }, (_, index) => ({ path: `src/f${index}.js` }));
  assert.equal(FILE_CHANGE_OVERVIEW_LIMIT, 5);
  assert.deepEqual(fileChangePage(changes), { page: 1, pageCount: 3, files: changes.slice(0, 5) });
  assert.deepEqual(fileChangePage(changes, 2).files, changes.slice(5, 10));
  assert.deepEqual(fileChangePage(changes, 3).files, changes.slice(10));
  assert.deepEqual(fileChangePage(changes.slice(0, 5), 3), { page: 1, pageCount: 1, files: changes.slice(0, 5) });
  assert.deepEqual(fileChangePage([], 2).files, []);
});

test('file change paths split into a dim directory and a filename', () => {
  assert.deepEqual(splitFileChangePath('src\\session\\turn.js'), {
    directory: 'src/session/',
    filename: 'turn.js',
  });
  assert.deepEqual(splitFileChangePath('README.md'), {
    directory: '',
    filename: 'README.md',
  });
});

test('create and delete rows use a word, edits keep line counts', () => {
  assert.deepEqual(fileChangeCountLabel({ action: 'create', linesAdded: 4, linesRemoved: 1 }), {
    kind: 'created',
  });
  assert.deepEqual(fileChangeCountLabel({ action: 'delete', linesAdded: 0, linesRemoved: 3 }), {
    kind: 'deleted',
  });
  assert.deepEqual(fileChangeCountLabel({ action: 'edit', linesAdded: 2, linesRemoved: 1 }), {
    kind: 'counts',
    added: 2,
    removed: 1,
  });
});

test('tool line previews become a unified patch Pierre can render', () => {
  const prepared = prepareFileChangeDiff(
    ['# edit src/a.js', '-12| old', '+12| new', '# edit src/a.js', '+20| extra'].join('\n'),
    { path: 'src/a.js' },
  );
  assert.equal(prepared.partial, true);
  assert.match(prepared.patch, /^diff --git a\/src\/a\.js b\/src\/a\.js/);
  assert.match(prepared.patch, /@@ -12,1 \+12,1 @@\n-old\n\+new/);
  assert.match(prepared.patch, /@@ -20,0 \+20,1 @@\n\+extra/);

  const unified = ['diff --git a/a.js b/a.js', '@@ -1,2 +1,2 @@', ' keep', '-old', '+new'].join('\n');
  assert.deepEqual(prepareFileChangeDiff(unified, { path: 'a.js' }), {
    patch: unified,
    partial: false,
  });
  const midFile = ['diff --git a/a.js b/a.js', '@@ -12,1 +12,1 @@', '-old', '+new'].join('\n');
  assert.equal(prepareFileChangeDiff(midFile).partial, true);
});

test('tool cards and the overview share one viewer patch', () => {
  const fromLines = toolMetaToFileChangeDiff({
    path: 'src/a.js',
    diffPreview: '-12| old\n+12| new',
  });
  const fromContents = toolMetaToFileChangeDiff({
    path: 'src/a.js',
    oldText: 'old',
    newText: 'new',
    changedLine: 12,
  });
  assert.equal(fromLines.patch, fromContents.patch);
  assert.match(fromLines.patch, /@@ -12,1 \+12,1 @@\n-old\n\+new/);
  assert.equal(fromLines.partial, true);
});

test('overview diff options follow OpenCode unified bars and word highlights', () => {
  assert.deepEqual(fileChangeDiffOptions('dark', { partial: false, patchLength: 40 }), {
    theme: { dark: 'pierre-dark', light: 'pierre-light' },
    themeType: 'dark',
    disableLineNumbers: false,
    overflow: 'wrap',
    diffStyle: 'unified',
    diffIndicators: 'bars',
    lineHoverHighlight: 'both',
    disableBackground: false,
    expansionLineCount: 20,
    hunkSeparators: 'line-info-basic',
    lineDiffType: 'word-line',
    maxLineDiffLength: 1000,
    tokenizeMaxLineLength: 1000,
    disableFileHeader: true,
  });
  assert.equal(
    fileChangeDiffOptions('light', { partial: true, patchLength: 40 }).hunkSeparators,
    'simple',
  );
  const large = fileChangeDiffOptions('dark', { partial: false, patchLength: 500_001 });
  assert.equal(large.lineDiffType, 'none');
  assert.equal(large.maxLineDiffLength, 0);
  assert.equal(large.tokenizeMaxLineLength, 1);
});

test('hunk-only patches are recognized and use old/new line columns', () => {
  const lines = resolveFileChangePreviewLines(
    ['@@ -7,2 +7,2 @@', '-before', '+after', ' context'].join('\n'),
  );

  assert.deepEqual(
    lines.map((line) => [line.oldNumber, line.newNumber, line.marker]),
    [
      ['7', '', '-'],
      ['', '7', '+'],
      ['8', '8', ' '],
    ],
  );
});

test('file tree groups shared folders on the page and preserves original action paths', () => {
  const files = ['src\\a.js', 'top.js', 'src/b.js', 'docs/guide.md'].map(path => ({ path }));
  const nodes = fileTreeNodes(files);
  assert.deepEqual(nodes.map(node => node.path), ['src/', 'src\\a.js', 'src/b.js', 'top.js', 'docs/guide.md']);
  assert.equal(nodes[1].file, files[0]);
  assert.equal(nodes[2].parent, 'src/');
  assert.equal(nodes[4].depth, 0);
  assert.equal(fileTreeNodes(files.slice(0, 1))[0].kind, 'file');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  restoredFileTreeMode,
  shouldLoadTreeForMode,
} from '../codemini-web/client/src/lib/file-tree-panel-state.js';

const panel = readFileSync(
  new URL('../codemini-web/client/src/components/FileTreePanel.jsx', import.meta.url),
  'utf8',
);

test('the tree loads only in tree mode, never on the transient "preview, nothing fetched yet" state', () => {
  assert.equal(shouldLoadTreeForMode('tree'), true);
  assert.equal(shouldLoadTreeForMode('preview'), false);
});

test('a persisted preview is restored only when it has content', () => {
  const preview = { kind: 'text', path: 'src/index.js', content: 'x' };
  assert.equal(restoredFileTreeMode({ mode: 'preview', preview }), 'preview');
  assert.equal(restoredFileTreeMode({ mode: 'preview', preview: null }), 'tree');
  assert.equal(restoredFileTreeMode({ mode: 'tree', preview }), 'tree');
  assert.equal(restoredFileTreeMode(null), 'tree');
  assert.equal(restoredFileTreeMode(undefined), 'tree');
});

test('FileTreePanel does not re-run the tree load when a file click flips mode to preview', () => {
  // Regression: the effect depended on `preview` and only skipped when it was truthy, so
  // clicking a file (mode="preview", preview=null) immediately called loadBrowse(), which
  // reset mode to "tree" and discarded the preview.
  assert.match(panel, /shouldLoadTreeForMode\(mode\)/);
  assert.match(panel, /\[loadBrowse, mode\]\);/);
  assert.equal(panel.includes('[loadBrowse, mode, preview]'), false);
  assert.match(panel, /useState\(\(\) => restoredFileTreeMode\(persistedState\)\)/);
});

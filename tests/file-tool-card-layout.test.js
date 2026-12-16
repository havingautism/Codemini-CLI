import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

test('file read and mutation tool cards share a compact file disclosure row', async () => {
  const source = await fs.readFile(
    'codemini-web/client/src/components/ToolCard.jsx',
    'utf8',
  );
  const css = await fs.readFile('codemini-web/client/style.css', 'utf8');

  assert.match(source, /toolName === "read" && filePath \? \{ path: filePath \} : null/);
  assert.match(source, /fileDisplayMeta && collapsible/);
  assert.match(source, /codemini-file-tool-row/);
  assert.match(source, /function FileToolHeaderMeta/);
  assert.match(
    source,
    /codemini-file-tool-row[\s\S]*?<DisclosureLeading open=\{open\}>[\s\S]*?<ToolCardIcon Icon=\{Icon\} \/>[\s\S]*?<\/DisclosureLeading>/,
  );
  assert.match(source, /<FileTypeIcon[\s\S]*?\{name \|\| "file"\}[\s\S]*?\{dir \?/);
  assert.doesNotMatch(source, /codemini-file-tool-caret/);
  assert.match(source, /text-\(--text-process-hover\)/);
  assert.match(source, /\(\{dir\}\)/);
  assert.match(source, /handleFileAction\(event, "open"\)/);
  assert.match(source, /handleFileAction\(event, "reveal"\)/);
  assert.match(source, /fileChangeDiffOptions\(themeType/);
  assert.match(source, /hasFilePreview \? \([\s\S]*?<FilePreview[\s\S]*?<ReadToolOutput[\s\S]*?<CodeOutputPreview content=\{conversationOutput\} wrap/);
  assert.equal(source.match(/className="codemini-tool-output-body"/g)?.length, 2);
  assert.match(css, /\.codemini-tool-output-body \{\s*margin-top: 4px;/);
  const read = await fs.readFile('codemini-web/client/src/components/ReadToolPreview.jsx', 'utf8');
  assert.match(read, /<CodeOutputPreview\s[^>]*\bwrap\b/);
  assert.match(css, /\.codemini-file-preview-scroll:has\(\.codemini-file-preview-gutter\) \{\s*margin-inline-start: 6px;/);
  assert.match(source, /<CodePreviewFrame label=\{label\} actions=\{stats\}/);
});

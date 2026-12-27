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
  const tool = await fs.readFile('codemini-web/client/src/components/assistant-ui/elements/tool-call.tsx', 'utf8');
  assert.match(source, /<ToolCall[\s\S]*?query=\{query\}[\s\S]*?actions=\{actions\}/);
  assert.match(source, /const query = fileDisplayMeta[\s\S]*?<FileToolHeaderMeta fileMeta=\{fileDisplayMeta\}/);
  assert.match(tool, /<\/CollapsibleTrigger>\s*\{actions\}/, 'file actions stay outside the toggle');
  assert.match(tool, /<CollapsibleContent[\s\S]*?children/);
  assert.match(source, /<FileTypeIcon[\s\S]*?\{name \|\| "file"\}[\s\S]*?\{dir \?/);
  assert.doesNotMatch(source, /codemini-file-tool-caret/);
  assert.match(source, /text-\(--text-process-hover\)/);
  assert.match(source, /\(\{dir\}\)/);
  assert.match(source, /handleFileAction\(event, "open"\)/);
  assert.match(source, /handleFileAction\(event, "reveal"\)/);
  const preview = await fs.readFile('codemini-web/client/src/components/DiffPreview.jsx', 'utf8');
  assert.doesNotMatch(preview, /PatchDiff|diffDetailed|diffCompact/);
  assert.match(preview, /<CodeDiff/);
  assert.match(source, /hasFilePreview \? \([\s\S]*?<FilePreview[\s\S]*?<ReadToolOutput/);
  assert.match(source, /result=\{fileOutput \? undefined : conversationOutput\}/);
  assert.match(tool, /<pre className="[^"]*whitespace-pre-wrap wrap-anywhere">\{result\}/);
  assert.match(source, /CodeBlockCopyButton code=\{conversationOutput\}/);
  assert.equal(source.match(/className="codemini-tool-output-body"/g)?.length, 1);
  assert.match(css, /\.codemini-tool-output-body \{\s*margin-top: 4px;/);
  const read = await fs.readFile('codemini-web/client/src/components/ReadToolPreview.jsx', 'utf8');
  assert.match(read, /<CodeOutputPreview\s[^>]*\bwrap\b/);
  assert.match(css, /\.codemini-file-preview-scroll:has\(\.codemini-file-preview-gutter\) \{\s*margin-inline-start: 6px;/);
  assert.match(source, /<DiffPreview path=\{meta.path\}/);
});

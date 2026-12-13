import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = process.cwd();
const style = fs.readFileSync(
  path.join(root, 'codemini-web', 'client', 'style.css'),
  'utf8',
);
const i18n = fs.readFileSync(
  path.join(root, 'codemini-web', 'client', 'i18n', 'index.js'),
  'utf8',
);
const conversationStyle = fs.readFileSync(
  path.join(root, 'codemini-web', 'client', 'src', 'conversation-design.css'),
  'utf8',
);

test('web typography uses one UI stack and one code stack', () => {
  assert.match(
    style,
    /--font-ui:\s*"Inter Variable",\s*"Noto Sans SC Variable"/,
  );
  assert.match(style, /--font-code:\s*"Geist Mono"/);
  assert.match(style, /--font-sans:\s*var\(--font-ui\)/);
  assert.match(style, /--font-mono:\s*var\(--font-code\)/);
  assert.doesNotMatch(style, /--font-sans:\s*-apple-system/);
  assert.doesNotMatch(style, /font-family:\s*"Geist"/);
});

test('chat prose keeps stable Windows metrics and neutral body tracking', () => {
  assert.match(
    conversationStyle,
    /--font-reading:\s*"Source Serif 4 Variable",\s*"Noto Serif SC Variable"/,
  );
  assert.match(
    conversationStyle,
    /\.codemini-chat-session \.msg-body\.codemini-assistant-markdown\s*\{[^}]*font-family:\s*var\(--font-chat\);[^}]*letter-spacing:\s*normal;/s,
  );
  assert.match(
    conversationStyle,
    /\.codemini-chat-session \.msg-body\.codemini-assistant-markdown\s*\{[^}]*font-size:\s*16px;[^}]*line-height:\s*1\.75;/s,
  );
  assert.match(
    conversationStyle,
    /@media \(max-width: 1920px\), \(max-height: 1080px\)\s*\{[^}]*\.msg-body\.codemini-assistant-markdown\s*\{[^}]*font-size:\s*15px;[^}]*line-height:\s*1\.7;/s,
  );
  assert.match(style, /font-optical-sizing:\s*auto;/);
});

test('inline code and real code blocks remain monospaced', () => {
  assert.match(
    conversationStyle,
    /\.codemini-chat-session \.msg-body :not\(pre\) > code\s*\{[^}]*font-family:\s*var\(--font-mono\);/s,
  );
  assert.match(
    style,
    /\.msg-body \[data-streamdown="code-block-body"\] pre\s*\{[^}]*font-family:\s*var\(--font-mono\)\s*!important;/s,
  );
});

test('resource library detail prose shares one readable UI type scale', async () => {
  const components = await Promise.all([
    fs.promises.readFile(path.join(root, 'codemini-web', 'client', 'src', 'components', 'MemoryDialog.jsx'), 'utf8'),
    fs.promises.readFile(path.join(root, 'codemini-web', 'client', 'src', 'components', 'SkillPanel.jsx'), 'utf8'),
    fs.promises.readFile(path.join(root, 'codemini-web', 'client', 'src', 'components', 'SoulPanel.jsx'), 'utf8'),
  ]);

  assert.match(
    style,
    /\.codemini-resource-detail-prose,\s*\.codemini-resource-detail-prose \.wmde-markdown\s*\{[^}]*font-family:\s*var\(--font-sans\);[^}]*font-size:\s*14px;[^}]*line-height:\s*1\.65;/s,
  );
  for (const component of components) {
    assert.match(component, /codemini-resource-detail-prose/);
  }
});

test('UI locale updates the document language for typography and accessibility', () => {
  assert.match(i18n, /document\.documentElement\.lang\s*=\s*locale === 'zh' \? 'zh-CN' : 'en'/);
  assert.match(i18n, /syncDocumentLocale\(current\)/);
  assert.match(i18n, /syncDocumentLocale\(locale\)/);
});

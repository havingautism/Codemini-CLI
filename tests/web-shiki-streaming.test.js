import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createCodePlugin,
  highlightCodeLines,
  resetCodePluginState,
} from '../codemini-web/client/src/lib/shiki-plugin.js';

function hasColor(tokens) {
  return Array.isArray(tokens)
    && tokens.some((line) => Array.isArray(line) && line.some((token) => token.htmlStyle || token.color));
}

test('an open code fence repaints on a rate limit instead of re-tokenizing every delta', async () => {
  resetCodePluginState();
  await highlightCodeLines('const seed = 1;', 'javascript');
  let clock = 0;
  const plugin = createCodePlugin({ preload: false, now: () => clock });

  const first = plugin.highlight({ code: 'const a = 1;', language: 'javascript', isIncomplete: true });
  assert.equal(first.tokens.length, 1);
  assert.ok(hasColor(first.tokens), 'streaming frames keep syntax colours');

  clock = 40;
  const throttled = plugin.highlight({
    code: 'const a = 1;\nconst b = 2;',
    language: 'javascript',
    isIncomplete: true,
  });
  assert.equal(throttled, first, 'skips re-tokenizing inside the rate limit window');

  clock = 600;
  const repainted = plugin.highlight({
    code: 'const a = 1;\nconst b = 2;',
    language: 'javascript',
    isIncomplete: true,
  });
  assert.notEqual(repainted, first);
  assert.equal(repainted.tokens.length, 2, 'paints the newest text once the window elapsed');
  assert.ok(hasColor(repainted.tokens));
});

test('a closed fence paints immediately and unknown languages stay plain', async () => {
  resetCodePluginState();
  await highlightCodeLines('const seed = 1;', 'javascript');
  let clock = 0;
  const plugin = createCodePlugin({ preload: false, now: () => clock });

  plugin.highlight({ code: 'const a = 1;', language: 'javascript', isIncomplete: true });
  clock = 10;
  const closed = plugin.highlight({
    code: 'const a = 1;\nconst b = 2;',
    language: 'javascript',
    isIncomplete: false,
  });
  assert.equal(closed.tokens.length, 2, 'closed fences bypass the rate limit');

  const unknown = plugin.highlight({ code: 'not a real language', language: 'no-such-language', isIncomplete: true });
  assert.deepEqual(unknown.tokens, [[{ content: 'not a real language' }]]);
});

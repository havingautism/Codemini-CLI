import test from "node:test";
import assert from "node:assert/strict";
import { previewLines, patchLines } from "../codemini-web/client/src/lib/code-diff.js";
import { getFileToolMeta } from "../codemini-web/client/src/lib/tool-card-display.js";

test("edit aliases and empty replacements render actual removals", () => {
  const meta = getFileToolMeta("edit", JSON.stringify({file_path: "a.js", old_string: "old", new_string: ""}));
  assert.equal(meta.path, "a.js");
  assert.ok(meta.hasOriginal && meta.hasReplacement);
  assert.deepEqual(previewLines({before: meta.oldText, after: meta.newText}), [{kind:"removed",text:"old"}]);
});

test("edits keep unchanged context and indentation", () => {
  const lines = previewLines({before:"a\n  b\nc",after:"a\n  d\nc"});
  assert.deepEqual(lines.map(line => line.kind), ["context","removed","added","context"]);
  assert.equal(lines[2].text, "  d");
});

test("patch headers do not count as changed source lines", () => {
  for (const patch of [
    "--- a/a.js\n+++ b/a.js\n@@ -2 +2 @@\n---i\n+++i",
    "*** Begin Patch\n*** Update File: a.js\n@@\n---i\n+++i\n*** End Patch",
  ]) {
    assert.deepEqual(patchLines(patch).filter(line => line.kind !== "context").map(({kind, text}) => ({kind, text})),
      [{kind:"removed", text:"--i"}, {kind:"added", text:"++i"}]);
  }
});

test("use captured changes over proposed content and avoid guessing overwrite stats", () => {
  assert.deepEqual(previewLines({preview:"-3| old\n+3| new", after:"unrelated"}),
    [{kind:"removed",text:"old",number:3},{kind:"added",text:"new",number:3}]);
  assert.equal(previewLines({action:"write",after:"abc"})[0].kind,"context");
  assert.equal(previewLines({action:"create",after:"abc"})[0].kind,"added");
});

test("new file starts at source line one and the tool agrees with the patch", () => {
  const patch = "diff --git a/a.py b/a.py\nnew file mode 100644\nindex abc..def\n--- /dev/null\n+++ b/a.py\n@@ -0,0 +1,2 @@\n+import sys\n+print(sys.version)\n";
  const lines = previewLines({path:"a.py",preview:patch});
  assert.equal(lines.length, 2);
  assert.deepEqual(lines[0], {kind:"added", number:1, text:"import sys"});
  assert.equal(getFileToolMeta("write", {}, {lines_added:3, diff_preview:patch}).added, 2);
});

test("context lines are not counted and hunk gaps keep source positions", () => {
  const patch = "@@ -3,2 +3,2 @@\n keep\n-old\n+new\n@@ -42 +42 @@\n-x\n+y";
  const meta = getFileToolMeta("edit", {}, {diff_preview:patch});
  assert.deepEqual([meta.added, meta.removed], [2,2]);
  assert.deepEqual(patchLines(patch).map(line => line.number),[3,4,4,undefined,42,42]);
});

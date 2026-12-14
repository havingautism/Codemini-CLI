import test from "node:test";
import assert from "node:assert/strict";
import { shellIntent } from "../codemini-web/client/src/lib/shell-intent.js";
import { layoutAnswerProcessWithPlans } from "../codemini-web/client/src/lib/answer-process.js";
import { extractKeyArg } from "../codemini-web/client/src/lib/tool-card-display.js";

test("only Shell uses an optional display-only description", () => {
  assert.deepEqual(shellIntent({
    name: "bash", arguments: { description: " 运行 Goal\n回归测试 ", command: "npm test" },
  }), { name: "bash", description: "运行 Goal 回归测试" });
  assert.deepEqual(shellIntent({ name: "powershell", arguments: '{"description":"Check build"}' }),
    { name: "powershell", description: "Check build" });
  assert.equal(shellIntent({ name: "read", arguments: { description: "Ignore me" } }), null);
  assert.equal(shellIntent({ name: "bash", arguments: { command: "npm test" } }), null);
  assert.equal(shellIntent({ name: "bash", arguments: '{"description":"not complete' }), null);
  assert.equal(shellIntent({ name: "bash", arguments: { description: "\n\u202e\t" } }), null);
  assert.equal(Array.from(shellIntent({ name: "bash", arguments: { description: "😀".repeat(100) } }).description).length, 72);
});

test("the description never replaces the actual command in details", () => {
  for (const name of ["run", "Bash", "powershell", "shell"]) {
    assert.equal(extractKeyArg({ description: "Check files", command: "git status" }, name), "git status");
    assert.equal(extractKeyArg({ description: "Check files" }, name), "");
  }
});

test("completed answers still fold their overall work process", () => {
  const cards = [{ name: "read" }, { name: "bash" }, { name: "edit" }];
  const answer = { type: "text", text: "Done" };
  const layout = layoutAnswerProcessWithPlans([{ type: "tools", cards }, answer]);
  assert.equal(layout.hasFold, true);
  assert.deepEqual(layout.items[0].groups[0].cards, cards);
  assert.equal(layout.items.at(-1).group, answer);
});

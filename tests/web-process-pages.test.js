import test from "node:test";
import assert from "node:assert/strict";
import { processPage, processRows, splitProcessToolGroups } from "../codemini-web/client/src/lib/answer-process.js";

test("process pages count individual calls and preserve interleaved thoughts", () => {
  const cards = Array.from({ length: 41 }, (_, id) => ({ id }));
  const thought = { type: "thinking", text: "checking" };
  const rows = processRows([
    { type: "tools", cards: cards.slice(0, 22) },
    { type: "process", groups: [thought, thought] },
    { type: "tools", cards: cards.slice(22) },
  ]);
  assert.equal(rows.length, 43);
  assert.equal(rows[23], thought);
  assert.deepEqual(rows.flatMap(row => row.cards ?? []), cards);
});

test("latest page is full and older pages cover all rows exactly once", () => {
  for (const total of [0, 1, 19, 20, 21, 40, 43, 200]) {
    let page = processPage(total);
    assert.equal(page.start, Math.max(0, total - 20));
    assert.equal(page.end, total);
    while (page.older) {
      const previous = processPage(total, page.older);
      assert.equal(previous.end, page.start);
      assert.ok(previous.end - previous.start <= 20);
      assert.deepEqual(processPage(total, previous.newer), page);
      page = previous;
    }
    assert.equal(page.start, 0);
  }
});

test("new calls leave the selected older range in place until returning to latest", () => {
  const historical = processPage(43).older;
  const page = processPage(68, historical);
  assert.deepEqual([page.start, page.end], [3, 23]);
  assert.equal(processPage(68, page.newer).start, 23);
  assert.equal(processPage(68).start, 48);
});

test("an interactive call appended to a paginated live tool batch keeps older calls pageable", () => {
  const reads = Array.from({ length: 24 }, (_, id) => ({ id, name: "read" }));
  const subagent = { id: "delegate", name: "run_subagent" };
  const question = { id: "question", name: "request_user_input" };
  const tail = { id: "tail", name: "read" };
  const isInteractive = item => item.name !== "read";
  const groups = [{ type: "tools", cards: [...reads, subagent, question, tail] }];
  const parts = splitProcessToolGroups(groups, isInteractive);
  assert.deepEqual(parts.map(group => group.cards), [reads, [subagent, question], [tail]]);
  assert.deepEqual(processPage(processRows([parts[0]]).length), {
    start: 4, end: 24, older: 4, newer: null,
  });
  assert.deepEqual(groups[0].cards, [...reads, subagent, question, tail]);
});

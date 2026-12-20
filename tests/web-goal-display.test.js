import test from "node:test";
import assert from "node:assert/strict";
import { findDockedGoal, goalStatusKey } from "../codemini-web/client/src/lib/goal-display.js";

test("only the newest actionable goal belongs in the composer", () => {
  const message = status => ({ role: "you", goalState: { status } });
  for (const status of ["starting", "active", "paused", "exhausted"]) {
    const current = message(status);
    assert.equal(findDockedGoal([current, { role: "assistant" }]), current);
    for (const end of ["cleared", "completed", "failed"]) {
      assert.equal(findDockedGoal([current, message(end)]), null);
    }
  }
  assert.equal(findDockedGoal([]), null);
});

test("goal summary and detail share transient status precedence", () => {
  const goal = { status: "active", checking: true };
  assert.equal(goalStatusKey(goal), "goalChecking");
  assert.equal(goalStatusKey({ ...goal, recovering: true }), "goalRecovering");
  assert.equal(goalStatusKey({ status: "paused" }, true), "goalResuming");
  assert.equal(goalStatusKey({ status: "exhausted" }), "goalStatusExhausted");
});

import test from "node:test";
import assert from "node:assert/strict";
import { findDockedGoal, goalResumeKey, goalStatusKey } from "../codemini-web/client/src/lib/goal-display.js";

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
  assert.equal(goalStatusKey({ ...goal, recovering: true }), "goalRetryingAcceptance");
  assert.equal(goalStatusKey({ status: "active", recovering: true }), "goalRecovering");
  assert.equal(goalStatusKey({ status: "paused" }, true), "goalResuming");
  assert.equal(goalStatusKey({ status: "exhausted" }), "goalStatusExhausted");
});

test("paused acceptance distinguishes retrying a check from resuming work", () => {
  const retry = { status: "paused", retryAcceptance: true };
  assert.equal(goalResumeKey(retry), "goalRetryAcceptance");
  assert.equal(goalResumeKey(retry, true), "goalChecking");
  assert.equal(goalStatusKey(retry, true), "goalChecking");
  assert.equal(goalResumeKey({ status: "paused" }), "goalResume");
});

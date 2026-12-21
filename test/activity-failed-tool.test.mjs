import assert from "node:assert/strict";
import { test } from "node:test";
import { failureReason } from "../web/lib/activity-rows.js";

test("failureReason keeps the outcome and drops a bare error prefix", () => {
  assert.equal(failureReason("Error: permission denied"), "permission denied");
  assert.equal(failureReason("Command failed: exit code 1"), "exit code 1");
  assert.equal(failureReason("wait_for_answer was blocked by the PM guard."), "wait_for_answer was blocked by the PM guard.");
  assert.equal(failureReason(""), "tool failed");
  assert.equal(failureReason("x".repeat(120)).length, 90);
  assert.match(failureReason("x".repeat(120)), /…$/);
});

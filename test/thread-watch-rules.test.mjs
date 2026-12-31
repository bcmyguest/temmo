// The settled rule behind "Tell me when this finishes": what the menu entry and the push both read.
import assert from "node:assert/strict";
import { test } from "node:test";
import { verdictOf, waitingKeys } from "../web/lib/thread-watch-rules.js";

const NOW = 1_800_000_000_000;
const idle = { id: "idle", online: true, runningJobs: 0, pending: [], lastActivityAt: NOW - 3_600_000 };

test("a thread with no session is not settled", () => {
  assert.equal(verdictOf([], NOW), null);
});

test("a thread with a working session is not settled", () => {
  assert.equal(verdictOf([idle, { ...idle, id: "busy", runningJobs: 1 }], NOW), null);
});

test("an agent on a background job is not settled", () => {
  assert.equal(verdictOf([{ ...idle, runningJobs: 2 }], NOW), null);
});

test("every session idle reads as finished", () => {
  assert.deepEqual(verdictOf([idle, { ...idle, id: "second" }], NOW), { word: "Finished", waiting: false });
});

test("a failed session reads as failed", () => {
  const crashed = { ...idle, id: "crashed", online: false, offlineReason: "crashed" };
  assert.deepEqual(verdictOf([idle, crashed], NOW), { word: "Failed", waiting: false });
});

test("a session that waits on the operator reads as a question and names its items", () => {
  const asking = { ...idle, id: "asking", pending: [{ id: "q1", blocking: true, kind: "question" }] };
  assert.deepEqual(verdictOf([asking], NOW), { word: "Asks you a question", waiting: true });
  assert.deepEqual(waitingKeys("alpha", [asking], NOW), ["alpha:q1"]);
});

test("waitingKeys is empty for a thread that does not wait", () => {
  assert.deepEqual(waitingKeys("alpha", [idle], NOW), []);
});

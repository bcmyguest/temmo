// The Start in picker lists operator threads only, and each session row names its role and harness:model.
import assert from "node:assert/strict";
import { test } from "node:test";
import { sessionDetail } from "../web/lib/agent-detail.js";
import { startableThreads } from "../web/lib/thread-groups.ts";

test("startableThreads leaves out team, pattern and factory run threads", () => {
  const threads = [{ id: "a" }, { id: "b", patternRun: "r1" }, { id: "c", patternRun: null }, { id: "d", patternRun: "" }];
  assert.deepEqual(startableThreads(threads).map(thread => thread.id), ["a", "c", "d"]);
  assert.deepEqual(startableThreads(), []);
});

test("sessionDetail is the role then harness:model, and drops what is unknown", () => {
  assert.equal(sessionDetail({ id: "claude#0000000000000001", role: "engineer", harness: "claude", model: "claude-haiku-5-5" }), "engineer · claude:claude-haiku-5-5");
  assert.equal(sessionDetail({ id: "codex#0000000000000002", peer: "codex", model: "" }), "codex");
  assert.equal(sessionDetail({ id: "cursor#0000000000000003", role: "reviewer" }), "reviewer · cursor");
  assert.equal(sessionDetail({ id: "claude#0000000000000004" }), "claude");
  assert.equal(sessionDetail({ id: "" }), "");
});

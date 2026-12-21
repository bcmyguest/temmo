// The Diff tab's refresh trigger (web/lib/diff-revision.js): the thread sessions' newest file-changing activity row.
import assert from "node:assert/strict";
import { test } from "node:test";
import { diffRevision } from "../web/lib/diff-revision.js";

const lead = "claude#0123456789abcdef";
const child = "codex#fedcba9876543210";
const row = (fields) => ({ agent: lead, type: "tool_result", time: 1, ...fields });

test("a read-only tool call leaves the revision alone; an edit, a shell call or a turn end moves it", () => {
  const items = [row({ tool: "Edit", callId: "e1", time: 10 })];
  const start = diffRevision(items, [lead]);
  assert.notEqual(start, "");
  for (const tool of ["Read", "Grep", "Glob", "WebFetch", "mcp__temmo__list_agents"]) {
    assert.equal(diffRevision([...items, row({ tool, callId: "r", time: 11 })], [lead]), start, tool + " changes no file");
  }
  for (const extra of [row({ tool: "Write", callId: "w", time: 11 }), row({ tool: "Bash", callId: "b", time: 11 }), row({ tool: "apply_patch", callId: "p", time: 11 }),
    row({ tool: "MultiEdit", type: "error", callId: "m", time: 11 }), row({ type: "stop", time: 11 })]) {
    assert.notEqual(diffRevision([...items, extra], [lead]), start, (extra.tool || extra.type) + " may change files");
  }
});

test("an open tool call does not count until its result arrives", () => {
  assert.equal(diffRevision([row({ type: "tool_call", tool: "Edit", callId: "e1" })], [lead]), "");
});

test("only the thread's sessions count, a child's edit included", () => {
  const other = row({ agent: "claude#1111111111111111", tool: "Edit", callId: "x", time: 20 });
  assert.equal(diffRevision([other], [lead]), "");
  const byChild = row({ agent: child, tool: "apply_patch", callId: "c", time: 20 });
  assert.notEqual(diffRevision([byChild], [lead, child]), "");
});

test("the newest change wins whatever the arrival order", () => {
  const newer = row({ tool: "Edit", callId: "new", time: 30 });
  const older = row({ tool: "Edit", callId: "old", time: 20 });
  assert.equal(diffRevision([newer, older], [lead]), diffRevision([newer], [lead]));
});

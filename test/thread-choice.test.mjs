// The New conversation screen's thread list: one row per open thread with its state in words, agents and branch.
import assert from "node:assert/strict";
import { test } from "node:test";
import { threadChoices } from "../web/lib/thread-choice.ts";

const HOUR = 3_600_000, NOW = Date.UTC(2026, 11, 30, 12);
const agent = (id, more) => ({ id, online: true, lastActivityAt: NOW - 2 * HOUR, ...more });
const agents = [
  agent("claude#1", { openCallAt: NOW - 60_000 }), agent("codex#2"), agent("claude#3", { pending: [{ kind: "Question", blocking: true }] }),
  agent("claude#4", { gone: true }), agent("cursor#5", { online: false, offlineReason: "exited 1" }),
];
const thread = (id, more) => ({ id, title: id, status: "active", updatedAt: NOW - 3 * HOUR, worktree: "/repo", sessions: [], ...more });
const threads = [
  thread("works", { sessions: ["claude#1", "codex#2", "claude#4"], worktree: "/repo/trees/login", pinned: true }),
  thread("asks", { sessions: ["claude#3"], branch: "fix/asks" }),
  thread("idle", { sessions: ["codex#2"], purpose: "Tidy the docs" }),
  thread("failed", { sessions: ["cursor#5"] }),
  thread("old", { sessions: ["codex#gone"], updatedAt: NOW - 90 * HOUR }),
  thread("later", { status: "snoozed" }),
  thread("closed", { status: "archived" }),
];
const listed = (options) => threadChoices({ threads, agents, now: NOW, branches: new Map([["/repo/trees/login", "fix/login"]]), ...options });
const ids = (groups) => groups.map(group => [group.id, group.rows.map(row => row.id)]);

test("threads group by state, finished and snoozed ones apart, archived ones left out", () => {
  assert.deepEqual(ids(listed()), [["waiting", ["asks"]], ["working", ["works"]], ["quiet", ["idle"]], ["finished", ["failed", "later", "old"]]]);
});

test("a row says its state, agents, last activity and where it works", () => {
  const rows = new Map(listed().flatMap(group => group.rows).map(row => [row.id, row]));
  assert.deepEqual([rows.get("works").state, rows.get("works").agents, rows.get("works").where, rows.get("works").isBranch], ["Working", "2 agents, 1 running", "fix/login", true]);
  assert.deepEqual([rows.get("asks").state, rows.get("asks").agents, rows.get("asks").where], ["Waiting on you", "1 agent", "fix/asks"]);
  assert.deepEqual([rows.get("idle").state, rows.get("idle").at, rows.get("idle").where, rows.get("idle").isBranch], ["Quiet", NOW - 2 * HOUR, "repo", false]);
  assert.equal(rows.get("failed").state, "Failed");
  assert.equal(rows.get("later").state, "Snoozed");
  assert.equal(rows.get("old").agents, "No agents");
});

test("a search matches title, purpose and branch, every word of it", () => {
  assert.deepEqual(ids(listed({ query: "docs tidy" })), [["quiet", ["idle"]]]);
  assert.deepEqual(ids(listed({ query: "FIX/login" })), [["working", ["works"]]]);
  assert.deepEqual(listed({ query: "nothing here" }), []);
});

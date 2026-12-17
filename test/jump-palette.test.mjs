// The jump palette: threads across every project, ranked needs you, failed, done, idle; matched by project, title, branch and #PR.
import assert from "node:assert/strict";
import { test } from "node:test";
import { jumpGroup, jumpMatch, jumpRank, jumpRowsOf } from "../web/lib/jump-palette.ts";

const NOW = 1_800_000_000_000;
const live = (id, extra = {}) => ({ id, peer: id.split("#")[0], online: true, openCallAt: undefined, ...extra });
const row = (project, thread, sessions = [], attention = 0) => ({ project, thread, sessions, attention });

const waitingRow = row("alpha", { id: "th_wait", title: "Fix login", branch: "lane/login", updatedAt: NOW - 5 }, [live("claude#aaaaaaaaaaaa")], 2);
const failedRow = row("beta", { id: "th_fail", title: "Crashed build", branch: "lane/crash", updatedAt: NOW - 1 },
  [{ id: "codex#bbbbbbbbbbbb", peer: "codex", online: false, offlineReason: "exited" }]);
const doneRow = row("gamma", { id: "th_done", title: "Docs audit", branch: "docs/audit", status: "archived", updatedAt: NOW - 3,
  prs: [{ number: 123, state: "merged" }] }, []);
const idleRow = row("alpha", { id: "th_idle", title: "Scout survey", branch: "scout/survey", updatedAt: NOW - 10 }, [live("claude#cccccccccccc")]);
const settledRow = row("beta", { id: "th_settled", title: "Old notes", branch: "notes", updatedAt: NOW - 20, sessions: ["claude#dddddddddddd"] },
  [{ id: "claude#dddddddddddd", peer: "claude", online: false }]);
const rows = [idleRow, doneRow, failedRow, waitingRow, settledRow];

test("an empty query lists every project's threads ranked needs you, failed, done, then idle", () => {
  const ranked = jumpRank("", rows, NOW).map(item => item.row.thread.id);
  assert.deepEqual(ranked, ["th_wait", "th_fail", "th_done", "th_settled", "th_idle"]);
});

test("a thread is needs you when the server's attention count for it is above 0, whatever its sessions look like", () => {
  assert.equal(jumpGroup(row("alpha", { id: "t1", updatedAt: 0 }, [], 1), NOW), "needs");
  assert.equal(jumpGroup(waitingRow, NOW), "needs");
});

test("a thread holding a crashed session is failed, and an archived or settled thread is done", () => {
  assert.equal(jumpGroup(failedRow, NOW), "failed");
  assert.equal(jumpGroup(doneRow, NOW), "done");
  assert.equal(jumpGroup(settledRow, NOW), "done");
  assert.equal(jumpGroup(idleRow, NOW), "idle");
});

test("typing matches the project, the thread title, the branch and #PR number across projects", () => {
  assert.deepEqual(jumpRank("gamma", rows, NOW).map(item => item.row.thread.id), ["th_done"]);
  assert.deepEqual(jumpRank("login", rows, NOW).map(item => item.row.thread.id), ["th_wait"]);
  assert.deepEqual(jumpRank("lane/crash", rows, NOW).map(item => item.row.thread.id), ["th_fail"]);
  assert.deepEqual(jumpRank("#123", rows, NOW).map(item => item.row.thread.id), ["th_done"]);
  assert.deepEqual(jumpRank("#12", rows, NOW).map(item => item.row.thread.id), ["th_done"]);
  assert.deepEqual(jumpRank("#99", rows, NOW), []);
});

test("a match keeps the attention order: a needs-you thread ranks above an idle one that matches as well", () => {
  const ids = jumpRank("alpha", rows, NOW).map(item => item.row.thread.id);
  assert.deepEqual(ids, ["th_wait", "th_idle"]);
});

test("jumpMatch scores a query 0 when nothing in the row contains it", () => {
  assert.equal(jumpMatch("zzz", waitingRow), 0);
  assert.ok(jumpMatch("fix", waitingRow) > 0);
});

test("jumpRowsOf gives each thread the attention count its own sessions get, and a crashed session makes it failed", () => {
  const asker = live("claude#eeeeeeeeeeee", { pending: [{ kind: "Approval", blocking: true }] });
  const crashed = { id: "codex#ffffffffffff", peer: "codex", online: false, offlineReason: "exited" };
  const quiet = live("claude#111111111111");
  const threads = [
    { id: "th_a", title: "Approve", sessions: [asker.id] },
    { id: "th_b", title: "Crash", sessions: [crashed.id] },
    { id: "th_c", title: "Quiet", sessions: [quiet.id, "claude#999999999999"] },
  ];
  const rows = jumpRowsOf("alpha", threads, [asker, crashed, quiet], [{ by: quiet.id, owner: undefined }], NOW);
  assert.deepEqual(rows.map(row => [row.project, row.thread.id, row.attention]), [["alpha", "th_a", 1], ["alpha", "th_b", 0], ["alpha", "th_c", 1]]);
  assert.equal(rows[1].sessions.length, 1, "a session the project does not list is left out");
  assert.equal(jumpGroup(rows[1], NOW), "failed");
  assert.equal(jumpGroup(rows[0], NOW), "needs");
});

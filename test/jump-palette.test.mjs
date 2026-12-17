// The jump palette: threads across every project, ranked needs you, failed, done, idle; matched by project, title, branch and #PR.
import assert from "node:assert/strict";
import { test } from "node:test";
import { jumpMatch, jumpRank, jumpRowsOf } from "../web/lib/jump-palette.ts";

const NOW = 1_800_000_000_000;
const live = (id, extra = {}) => ({ id, peer: id.split("#")[0], online: true, openCallAt: undefined, ...extra });
// A row as the server sends it: the group already worked out.
const row = (project, id, group, extra = {}) => ({ project, id, title: "", prs: [], updatedAt: 0, attention: 0, group, ...extra });

const waitingRow = row("alpha", "th_wait", "needs", { title: "Fix login", branch: "lane/login", updatedAt: NOW - 5, attention: 2 });
const failedRow = row("beta", "th_fail", "failed", { title: "Crashed build", branch: "lane/crash", updatedAt: NOW - 1 });
const doneRow = row("gamma", "th_done", "done", { title: "Docs audit", branch: "docs/audit", updatedAt: NOW - 3, prs: [123] });
const idleRow = row("alpha", "th_idle", "idle", { title: "Scout survey", branch: "scout/survey", updatedAt: NOW - 10 });
const settledRow = row("beta", "th_settled", "done", { title: "Old notes", branch: "notes", updatedAt: NOW - 20 });
const rows = [idleRow, doneRow, failedRow, waitingRow, settledRow];

test("an empty query lists every project's threads ranked needs you, failed, done, then idle, newest first within a group", () => {
  assert.deepEqual(jumpRank("", rows).map(item => item.id), ["th_wait", "th_fail", "th_done", "th_settled", "th_idle"]);
});

test("typing matches the project, the thread title, the branch and #PR number across projects", () => {
  assert.deepEqual(jumpRank("gamma", rows).map(item => item.id), ["th_done"]);
  assert.deepEqual(jumpRank("login", rows).map(item => item.id), ["th_wait"]);
  assert.deepEqual(jumpRank("lane/crash", rows).map(item => item.id), ["th_fail"]);
  assert.deepEqual(jumpRank("#123", rows).map(item => item.id), ["th_done"]);
  assert.deepEqual(jumpRank("#12", rows).map(item => item.id), ["th_done"]);
  assert.deepEqual(jumpRank("#99", rows), []);
  assert.deepEqual(jumpRank("#abc", rows), []);
});

test("a match keeps the attention order: a needs-you thread ranks above an idle one that matches as well", () => {
  assert.deepEqual(jumpRank("alpha", rows).map(item => item.id), ["th_wait", "th_idle"]);
});

test("jumpMatch scores a query 0 when nothing in the row contains it", () => {
  assert.equal(jumpMatch("zzz", waitingRow), 0);
  assert.ok(jumpMatch("fix", waitingRow) > 0);
});

test("jumpRowsOf sends only what the palette shows, with the group worked out from the thread's sessions", () => {
  const asker = live("claude#eeeeeeeeeeee", { pending: [{ kind: "Approval", blocking: true }] });
  const crashed = { id: "codex#ffffffffffff", peer: "codex", online: false, offlineReason: "exited" };
  const quiet = live("claude#111111111111");
  const ended = { id: "claude#222222222222", peer: "claude", online: false };
  const threads = [
    { id: "th_a", title: "Approve", branch: "lane/a", sessions: [asker.id], updatedAt: 5, worktree: "/x", leadSession: asker.id },
    { id: "th_b", title: "Crash", sessions: [crashed.id], prs: [{ number: 7, state: "open", url: "https://x/7" }, { state: "draft" }] },
    { id: "th_c", title: "Quiet", sessions: [quiet.id, "claude#999999999999"] },
    { id: "th_d", title: "Archived", status: "archived", sessions: [] },
    { id: "th_e", title: "Settled", sessions: [ended.id] },
    { id: "th_f", sessions: [quiet.id] },
  ];
  const out = jumpRowsOf("alpha", threads, [asker, crashed, quiet, ended], [{ by: quiet.id, owner: undefined }], NOW);
  assert.deepEqual(out[0], { project: "alpha", id: "th_a", title: "Approve", branch: "lane/a", prs: [], updatedAt: 5, attention: 1, group: "needs" });
  assert.deepEqual(out[1], { project: "alpha", id: "th_b", title: "Crash", prs: [7], updatedAt: 0, attention: 0, group: "failed" });
  // A task question whose asker is in the thread counts, as attentionCount does; th_f shares that session.
  assert.deepEqual(out.map(item => [item.id, item.attention, item.group]),
    [["th_a", 1, "needs"], ["th_b", 0, "failed"], ["th_c", 1, "needs"], ["th_d", 0, "done"], ["th_e", 0, "done"], ["th_f", 1, "needs"]]);
  for (const item of out) assert.deepEqual(Object.keys(item).filter(key => !["project", "id", "title", "branch", "prs", "updatedAt", "attention", "group"].includes(key)), []);
});

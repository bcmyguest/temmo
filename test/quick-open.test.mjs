import assert from "node:assert/strict";
import { test } from "node:test";
import { quickOpenRank, quickOpenRows, quickOpenStatus } from "../web/lib/quick-open.ts";

const row = (fields) => ({ project: "temmo", group: "active", updatedAt: 1, ...fields });

test("an empty query ranks needs you, then failed, then done, then idle, newest first within a bucket", () => {
  const rows = [
    row({ id: "idle-old", updatedAt: 1 }),
    row({ id: "done", group: "settled", updatedAt: 9 }),
    row({ id: "failed", failed: "runner exited", updatedAt: 2 }),
    row({ id: "waiting", group: "waiting", updatedAt: 3 }),
    row({ id: "idle-new", updatedAt: 8 }),
    row({ id: "gone", group: "archived", updatedAt: 99 }),
  ];
  assert.deepEqual(quickOpenRows(rows, "").map(item => item.id), ["waiting", "failed", "done", "idle-new", "idle-old"]);
  assert.deepEqual([quickOpenRank(rows[3]), quickOpenRank(rows[2]), quickOpenRank(rows[1]), quickOpenRank(rows[0])], [0, 1, 2, 3]);
});

test("a typed query matches the project, the thread title, the branch and a PR number", () => {
  const rows = [
    row({ id: "a", project: "orca", title: "Jump palette", branch: "team/jump", updatedAt: 1 }),
    row({ id: "b", project: "temmo", title: "Title team threads", branch: "team/title", prs: [{ number: 289, state: "closed" }], updatedAt: 2 }),
    row({ id: "c", project: "temmo", title: "Unread state", branch: "team/unread", updatedAt: 3 }),
  ];
  assert.deepEqual(quickOpenRows(rows, "orca").map(item => item.id), ["a"]);
  assert.deepEqual(quickOpenRows(rows, "palette").map(item => item.id), ["a"]);
  assert.deepEqual(quickOpenRows(rows, "team/title").map(item => item.id), ["b"]);
  assert.deepEqual(quickOpenRows(rows, "#289").map(item => item.id), ["b"]);
  assert.deepEqual(quickOpenRows(rows, "289").map(item => item.id), ["b"]);
  assert.deepEqual(quickOpenRows(rows, "zzz"), []);
});

test("a pinned thread ranks and reads by its shown status, not its Pinned group", () => {
  const done = row({ id: "pinned-done", group: "pinned", shown: "settled", updatedAt: 1 });
  const working = row({ id: "pinned-working", group: "pinned", shown: "working", updatedAt: 9 });
  const idle = row({ id: "idle", updatedAt: 5 });
  assert.deepEqual(quickOpenRows([working, idle, done], "").map(item => item.id), ["pinned-done", "pinned-working", "idle"]);
  assert.deepEqual([done, working, idle].map(quickOpenStatus), ["Done", "Working", "Idle"]);
});

test("the list is capped, and archived threads never show", () => {
  const rows = Array.from({ length: 60 }, (_, i) => row({ id: "t" + i, updatedAt: i }));
  assert.equal(quickOpenRows(rows, "").length, 50);
  assert.equal(quickOpenRows([row({ id: "x", group: "archived" })], "").length, 0);
});

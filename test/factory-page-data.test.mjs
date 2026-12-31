// The Factory page's sections from the task store: what needs the operator, the open board tasks, what is ready, and what landed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { factoryHome } from "../lib/factory-home.ts";

// Local noon on 2026-12-30: "today" starts at local midnight.
const NOW = new Date(2026, 11, 30, 12, 0).getTime();
const MIN = 60_000;
const at = (minutesAgo) => NOW - minutesAgo * MIN;
const merged = (id, minutesAgo) => ({ at: at(minutesAgo), by: "merge-sweep", text: `merged #${id} at ${"a".repeat(40)}` });

test("a building task carries its owner, its newest progress line and when that line was written", () => {
  const home = factoryHome({ now: NOW, tasks: [{ id: "a", title: "Allow or deny", status: "building", owner: "qwen#2", updated: at(12),
    progress: [{ at: at(30), by: "qwen#2", text: "writing the change" }, { at: at(12), by: "qwen#2", text: "running the tests" }] }] });
  assert.deepEqual(home.board, [{ id: "a", title: "Allow or deny", status: "building", owner: "qwen#2", ownerRunningJobs: 0, review: null,
    updated: at(12), last: null, activity: "running the tests", at: at(12) }]);
});

test("a review carries its verdict, and a task with no progress line counts from its update time", () => {
  const home = factoryHome({ now: NOW, tasks: [
    { id: "r", title: "Review me", status: "review", owner: "codex#1", updated: at(5), review: { decision: "", stale: true }, progress: [] },
    { id: "b", title: "Build me", status: "building", owner: "qwen#3", updated: at(40), ownerRunningJobs: 2, last: { at: at(9) }, progress: [] },
  ] });
  assert.deepEqual(home.board.map(({ id, review, at: when, ownerRunningJobs, last }) => [id, review, when, ownerRunningJobs, last]),
    [["r", { decision: "", stale: true }, at(5), 0, null], ["b", null, at(40), 2, { at: at(9) }]]);
});

test("a blocked task is on the board with its newest progress line", () => {
  const home = factoryHome({ now: NOW, tasks: [{ id: "s", title: "Setup checks", status: "blocked", progress: [{ at: at(60), text: "tests failed" }] }] });
  assert.equal(home.board[0].activity, "tests failed");
});

test("a merge question the sweep or land asked is needs-you until it is answered", () => {
  const question = (by, extra = {}) => ({ text: "Merge the fix?", by, options: ["Merge", "Hold"], at: at(3), ...extra });
  const home = factoryHome({ now: NOW, tasks: [
    { id: "m", title: "Phone back button", status: "review", question: question("merge-sweep") },
    { id: "answered", title: "Answered", status: "review", question: question("land", { answer: { text: "Merge", by: "me", at: at(1) } }) },
    { id: "other", title: "Other asker", status: "review", question: question("pm") },
    { id: "gone", title: "Done", status: "done", question: question("land") },
  ] });
  assert.deepEqual(home.needsYou, [{ id: "m", title: "Phone back button", question: "Merge the fix?", options: ["Merge", "Hold"] }]);
});

test("a decided task is ready only once every task it is blocked by is done", () => {
  const home = factoryHome({ now: NOW, tasks: [
    { id: "dep", title: "Dependency", status: "building", blockers: [] },
    { id: "wait", title: "Waits", status: "decided", blockers: ["dep"] },
    { id: "free", title: "Free", status: "decided", blockers: [] },
    { id: "after", title: "After done", status: "decided", blockers: ["old"] },
    { id: "old", title: "Old", status: "done", blockers: [] },
  ] });
  assert.equal(home.ready, 2);
  assert.deepEqual(home.upNext.map(item => item.id), ["free", "after"]);
});

test("up next lists at most three ready tasks in priority order", () => {
  const task = (id, priority) => ({ id, title: id, status: "decided", blockers: [], ...(priority ? { priority } : {}) });
  const home = factoryHome({ now: NOW, tasks: [task("low", "P3"), task("top", "P0"), task("mid", "P1"), task("last", "P2")] });
  assert.equal(home.ready, 4);
  assert.deepEqual(home.upNext.map(item => item.id), ["top", "mid", "last"]);
});

test("landed today counts local-day merges newest first; the week counts seven days", () => {
  const home = factoryHome({ now: NOW, tasks: [
    { id: "x", title: "Home shows what changed", status: "done", progress: [merged(101, 90), merged(102, 30)] },
    // Before local midnight, which is 720 minutes before this noon.
    { id: "y", title: "Agents wait out a limit", status: "done", progress: [merged(103, 800), { at: at(10), text: "released: something" }] },
    { id: "z", title: "Old merge", status: "done", progress: [merged(104, 60 * 24 * 9)] },
  ] });
  assert.deepEqual(home.landedToday.map(item => [item.id, item.at]), [["x", at(30)], ["x", at(90)]]);
  assert.equal(home.landedWeek, 3);
});

test("an empty store gives empty sections and zero counts", () => {
  assert.deepEqual(factoryHome({ now: NOW }), { needsYou: [], board: [], ready: 0, upNext: [], landedToday: [], landedWeek: 0 });
});

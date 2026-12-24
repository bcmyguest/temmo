// The thread list across projects: what each row says, what the snapshot keeps, and when a thread reads.
import assert from "node:assert/strict";
import { test } from "node:test";
import { capFleet, fleetGroups, fleetKey, liveThreads, nextWaiting, projectFleet, readFleet } from "../web/lib/fleet-threads.ts";

const NOW = 1_800_000_000_000;
const thread = (id, fields = {}) => ({ id, title: "Title " + id, sessions: ["claude#" + id], status: "active", createdAt: NOW - 9_000_000, updatedAt: NOW - 1000, ...fields });
const agent = (id, fields = {}) => ({ id: "claude#" + id, peer: "claude", online: true, seenAt: NOW - 1000, ...fields });
const one = (fields, seat, items = []) => projectFleet("web", [thread("a", fields)], [agent("a", seat)], items, NOW)[0];

test("a thread waits when its session has an open item, and an AFK hold is not waiting", () => {
  assert.equal(one({}, {}).state, "");
  assert.equal(one({}, {}, [{ kind: "Question", from: "claude#a" }]).state, "waiting");
  assert.equal(one({}, {}, [{ kind: "TaskQuestion", from: "", owner: "claude#a" }]).state, "waiting");
  assert.equal(one({}, { afkHold: true }).state, "afk");
  assert.equal(one({}, { afkHold: true }, [{ kind: "Question", from: "claude#a" }]).state, "waiting", "a held session with a question waits");
});

test("a post newer than the last visit is unread; an archived thread is left out", () => {
  assert.equal(one({ lastPostAt: NOW - 500, seenAt: NOW - 600 }, {}).unread, true);
  assert.equal(one({ lastPostAt: NOW - 500, seenAt: NOW - 400 }, {}).unread, false);
  assert.deepEqual(projectFleet("web", [thread("a", { status: "archived", lastPostAt: NOW })], [], [], NOW), []);
});

test("the snapshot keeps every thread with a state, caps the rest and counts every unread one", () => {
  const row = (id, fields = {}) => ({ id, project: "web", title: id, state: "", unread: false, harnesses: [], activityAt: 1, at: 1, ...fields });
  const fleet = capFleet([...Array.from({ length: 40 }, (_, index) => row("quiet" + index, { at: 1000 + index })),
    ...Array.from({ length: 120 }, (_, index) => row("unread" + index, { unread: true, at: 10 + index })), row("old", { state: "waiting", at: 0 })]);
  assert.equal(fleet.unread, 120);
  const groups = fleetGroups(fleet.threads);
  assert.deepEqual([groups.waiting.length, groups.unread.length, groups.recent.length], [1, 99, 10]);
  assert.equal(groups.recent[0].id, "quiet39", "the newest first");
});

test("a thread this browser opened reads at once, until newer activity", () => {
  const fleet = { unread: 5, threads: [{ id: "a", unread: true, activityAt: 100 }, { id: "b", unread: true, activityAt: 100 }] };
  assert.deepEqual(readFleet(fleet, { a: 100, b: 99 }), { unread: 4, threads: [{ id: "a", unread: false, activityAt: 100 }, { id: "b", unread: true, activityAt: 100 }] });
  assert.deepEqual(readFleet(undefined, {}), { threads: [], unread: 0 });
});

const live = (id, project, state, at) => ({ id, project, title: id, state, unread: false, harnesses: [], activityAt: at, at });

test("the live list holds waiting threads by the longest wait, then working ones by project, and no held or idle ones", () => {
  const rows = [live("w-new", "a", "waiting", 30), live("run-b", "b", "working", 90), live("idle", "a", "", 99), live("held", "a", "afk", 5), live("w-old", "z", "waiting", 10), live("run-a", "a", "working", 1)];
  assert.deepEqual(liveThreads(rows).map(group => [group.id, group.rows.map(row => row.id)]), [["waiting", ["w-old", "w-new"]], ["working", ["run-a", "run-b"]]]);
  assert.deepEqual(liveThreads([live("idle", "a", "", 1)]), []);
});

test("Next waiting visits every waiting thread before it returns to one, also when the open one was answered", () => {
  const [a, b, c] = [live("a", "x", "waiting", 10), live("b", "y", "waiting", 20), live("c", "x", "waiting", 30)], visits = new Map();
  let order = 0;
  const visit = row => { visits.set(fleetKey(row), ++order); return row; };
  assert.equal(nextWaiting([a, b, c], undefined, visits), a, "the longest wait first");
  visit(a);
  assert.equal(nextWaiting([a, b, c], a, visits), b);
  visit(b);
  assert.equal(nextWaiting([a, c], { ...b, state: "" }, visits), c, "b was answered; a was passed over, so c comes first");
  visit(c);
  assert.equal(nextWaiting([a, c], c, visits), a, "round again");
  assert.equal(nextWaiting([c], c, visits), undefined, "only the open one waits");
  const again = { ...b, activityAt: 40, at: 40 };
  visit(a);
  assert.equal(nextWaiting([a, again, c], a, visits), again);
  visit(again);
  assert.equal(nextWaiting([{ ...a, activityAt: 50, at: 50 }, again, c], again, visits), c, "two busy threads do not hide the third");
});

test("threads with the same id in two projects count as two", () => {
  const [one, two] = [live("a", "x", "waiting", 10), live("a", "y", "waiting", 20)];
  assert.equal(nextWaiting([one, two], one, new Map([[fleetKey(one), 1]])), two);
});

// The thread list across projects: what each row says, what the snapshot keeps, and when a thread reads.
import assert from "node:assert/strict";
import { test } from "node:test";
import { capFleet, fleetGroups, projectFleet, readFleet } from "../web/lib/fleet-threads.ts";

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

// Unread state on thread rows: a thread with agent activity since the operator last opened it, and the count the bell shows.
import assert from "node:assert/strict";
import { test } from "node:test";
import { THREAD_SEEN_KEY, isThreadUnread, markThreadsSeen, readThreadSeen, threadActivityAt, unreadThreadCount, withThreadAgents, writeThreadSeen } from "../web/lib/thread-unread.js";

// A row whose member agent last spoke at activity (ms); updatedAt is what an operator metadata edit moves.
const row = (id, activity, { status = "active", updatedAt = 0 } = {}) => ({ id, status, updatedAt, agents: activity === undefined ? [] : [{ id: id + "#s", lastMessageAt: activity }] });

/** Storage that holds one value under the key, or throws on every call. */
function storage(value) {
  const map = new Map(value === undefined ? [] : [[THREAD_SEEN_KEY, value]]);
  return { getItem: key => map.get(key) ?? null, setItem: (key, text) => map.set(key, text), map };
}
const broken = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("quota"); } };

test("a thread is unread only when a member agent acted after the operator last opened it", () => {
  const seen = { a: 100, b: 200 };
  assert.equal(isThreadUnread(row("a", 150), seen, ""), true, "a member's reply after the last open");
  assert.equal(isThreadUnread(row("b", 200), seen, ""), false, "same instant as the last open is read");
  assert.equal(isThreadUnread(row("c", 999), seen, ""), false, "no record yet: never unread on first sight");
  assert.equal(isThreadUnread(row("a", 150), seen, "a"), false, "the open thread is never unread");
  assert.equal(isThreadUnread(row("a", undefined), { a: 100 }, ""), false, "a thread with no member agents has no activity");
});

test("a member's reply bolds the thread even though updatedAt never moved (review F1)", () => {
  const seen = markThreadsSeen({}, [row("a", 100, { updatedAt: 100 })], "a");
  assert.equal(isThreadUnread(row("a", 300, { updatedAt: 100 }), seen, ""), true, "updatedAt unchanged, agent replied");
  const turn = { id: "a", updatedAt: 100, agents: [{ id: "a#s", lastMessageAt: 100, lastActivityAt: 350 }] };
  assert.equal(isThreadUnread(turn, seen, ""), true, "a running turn counts as activity too");
});

test("an operator metadata edit does not bold the thread (review F2)", () => {
  const seen = markThreadsSeen({}, [row("a", 100, { updatedAt: 100 })], "");
  // Pin, snooze, rename or move bumps updated_at with no agent activity.
  assert.equal(isThreadUnread(row("a", 100, { updatedAt: 900 }), seen, ""), false, "updated_at alone is not activity");
  assert.equal(threadActivityAt(row("a", 100, { updatedAt: 900 })), 100);
});

test("markThreadsSeen records a first sight, and the open thread, at the member activity time", () => {
  const seen = { a: 100 };
  const rows = [row("a", 150), row("b", 300)];
  const next = markThreadsSeen(seen, rows, "a");
  assert.deepEqual(next, { a: 150, b: 300 });
  assert.equal(seen.a, 100, "the input is not mutated");
  assert.equal(markThreadsSeen(next, rows, ""), next, "nothing to change returns the same object");
});

test("the open thread's record follows the server's agent activity time, not the browser clock", () => {
  // The browser clock runs a minute ahead of the server: a reply the server stamps after the operator left must still be unread.
  const seen = markThreadsSeen({}, [row("a", 10_000)], "a");
  assert.equal(seen.a, 10_000);
  assert.equal(isThreadUnread(row("a", 10_500), seen, ""), true, "a reply after leaving is unread despite the skewed clock");
  assert.equal(markThreadsSeen(seen, [row("a", 10_000)], "a"), seen, "a later frame with no change keeps the same record, so nothing is written");
});

test("a thread that changes after first sight, and is not open, counts as unread", () => {
  const seen = markThreadsSeen({}, [row("a", 100), row("b", 100)], "a");
  assert.deepEqual(seen, { a: 100, b: 100 });
  assert.equal(isThreadUnread(row("b", 400), seen, "a"), true);
  assert.equal(isThreadUnread(row("a", 400), markThreadsSeen(seen, [row("a", 400)], "a"), "a"), false, "open threads stay read");
});

test("unreadThreadCount counts unread, non-archived threads and ignores the open one", () => {
  const seen = { a: 500, b: 300, c: 300, d: 300 };
  const rows = [row("a", 400), row("b", 400), row("c", 400, { status: "archived" }), row("d", 200)];
  assert.equal(unreadThreadCount(rows, seen, ""), 1, "a is read at 500; b counts; c is archived; d did not change");
  assert.equal(unreadThreadCount(rows, seen, "b"), 0, "the open thread is not counted");
  assert.equal(unreadThreadCount(undefined, seen, ""), 0, "no threads yet");
});

test("withThreadAgents attaches each thread's listed session cards, as the sidebar does", () => {
  const agents = [{ id: "claude#1", lastMessageAt: 40 }, { id: "codex#2", lastMessageAt: 90 }];
  const [thread] = withThreadAgents([{ id: "t", sessions: ["codex#2", "gone#9"] }], agents);
  assert.deepEqual(thread.agents.map(agent => agent.id), ["codex#2"]);
  assert.equal(threadActivityAt(thread), 90);
  assert.equal(threadActivityAt({ id: "none" }), 0);
});

test("the record lives in this browser's storage and a broken storage reads as nothing recorded", () => {
  const store = storage();
  assert.deepEqual(readThreadSeen(store), {});
  writeThreadSeen(store, { a: 42 });
  assert.equal(store.map.get(THREAD_SEEN_KEY), JSON.stringify({ a: 42 }));
  assert.deepEqual(readThreadSeen(store), { a: 42 });
  assert.deepEqual(readThreadSeen(storage("not json")), {}, "a corrupt record reads as none");
  assert.deepEqual(readThreadSeen(storage('{"a":"soon","b":7}')), { b: 7 }, "only numeric times are kept");
  assert.deepEqual(readThreadSeen(broken), {});
  assert.doesNotThrow(() => writeThreadSeen(broken, { a: 1 }));
  assert.deepEqual(readThreadSeen(undefined), {});
});

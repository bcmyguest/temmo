// Unread state on thread rows: a thread with activity since the operator last opened it, and the count the bell shows.
import assert from "node:assert/strict";
import { test } from "node:test";
import { THREAD_SEEN_KEY, isThreadUnread, markThreadsSeen, readThreadSeen, unreadThreadCount, writeThreadSeen } from "../web/lib/thread-unread.js";

const row = (id, updatedAt, status = "active") => ({ id, updatedAt, status });

/** Storage that holds one value under the key, or throws on every call. */
function storage(value) {
  const map = new Map(value === undefined ? [] : [[THREAD_SEEN_KEY, value]]);
  return { getItem: key => map.get(key) ?? null, setItem: (key, text) => map.set(key, text), map };
}
const broken = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("quota"); } };

test("a thread is unread only when it changed after the operator last opened it", () => {
  const seen = { a: 100, b: 200 };
  assert.equal(isThreadUnread(row("a", 150), seen, ""), true, "activity after the last open");
  assert.equal(isThreadUnread(row("b", 200), seen, ""), false, "same instant as the last open is read");
  assert.equal(isThreadUnread(row("c", 999), seen, ""), false, "no record yet: never unread on first sight");
  assert.equal(isThreadUnread(row("a", 150), seen, "a"), false, "the open thread is never unread");
  assert.equal(isThreadUnread({ id: "a" }, { a: 100 }, ""), false, "a thread with no updatedAt is read");
});

test("markThreadsSeen records a first sight, and the open thread, at the thread's own activity time", () => {
  const seen = { a: 100 };
  const rows = [row("a", 150), row("b", 300)];
  const next = markThreadsSeen(seen, rows, "a");
  assert.deepEqual(next, { a: 150, b: 300 });
  assert.equal(seen.a, 100, "the input is not mutated");
  assert.equal(markThreadsSeen(next, rows, ""), next, "nothing to change returns the same object");
});

test("the open thread's record follows the server's activity time, not the browser clock", () => {
  // The browser clock runs a minute ahead of the server: a change the server stamps after the operator left must still be unread.
  const browserNow = 10_000 + 60_000;
  const seen = markThreadsSeen({}, [row("a", 10_000)], "a");
  assert.equal(seen.a, 10_000);
  assert.equal(isThreadUnread(row("a", 10_500), seen, ""), true, "a change after leaving is unread despite the skewed clock");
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
  const rows = [row("a", 400), row("b", 400), row("c", 400, "archived"), row("d", 200)];
  assert.equal(unreadThreadCount(rows, seen, ""), 1, "a is read at 500; b counts; c is archived; d did not change");
  assert.equal(unreadThreadCount(rows, seen, "b"), 0, "the open thread is not counted");
  assert.equal(unreadThreadCount(undefined, seen, ""), 0, "no threads yet");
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

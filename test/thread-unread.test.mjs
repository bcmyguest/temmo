// Unread thread rows (docs/threads.md "Unread"): the rule, the bell's count and badge, and the row flag threadGroups gives.
import assert from "node:assert/strict";
import { test } from "node:test";
import { threadGroups } from "../web/lib/thread-groups.ts";
import { BELL_CAP, bellBadge, isUnread, lastActivityOf, unreadCount } from "../web/lib/thread-unread.js";

const NOW = 1_800_000_000_000;
const lead = "claude#aaaaaaaaaaaa";

test("a thread is unread when its newest post or run event is newer than last-opened", () => {
  const agents = [{ id: lead, lastActivityAt: 500 }];
  const thread = { id: "th_0000000000000001", createdAt: 100, sessions: [lead], lastPostAt: 300, seenAt: 200 };
  assert.equal(lastActivityOf(thread, agents), 500, "the run event is the newest");
  assert.equal(isUnread(thread, agents), true);
  assert.equal(isUnread({ ...thread, seenAt: 500 }, agents), false, "opened at the same instant reads");
  assert.equal(isUnread({ ...thread, seenAt: 600 }, agents), false);
});

test("a newer post makes the row unread; activity of sessions outside the thread does not", () => {
  const agents = [{ id: lead, lastActivityAt: 50 }, { id: "codex#bbbbbbbbbbbb", lastActivityAt: 999 }];
  const thread = { id: "th_0000000000000002", createdAt: 10, sessions: [lead], lastPostAt: 400, seenAt: 300 };
  assert.equal(isUnread(thread, agents), true);
  assert.equal(isUnread({ ...thread, lastPostAt: 250 }, agents), false);
});

test("the operator's own newest post raises the baseline: what was posted before it reads", () => {
  const base = { id: "th_0000000000000009", createdAt: 1, sessions: [], ownPostAt: 400, seenAt: null };
  assert.equal(isUnread({ ...base, lastPostAt: 300 }, []), false);
  assert.equal(isUnread({ ...base, lastPostAt: 500 }, []), true);
  assert.equal(isUnread({ ...base, seenAt: 350, lastPostAt: 380 }, []), false, "a mark older than the own post keeps the own post as the floor");
});

test("with no last-opened time the thread's creation is the baseline", () => {
  assert.equal(isUnread({ id: "th_0000000000000003", createdAt: 100, sessions: [], lastPostAt: 150 }, []), true);
  assert.equal(isUnread({ id: "th_0000000000000003", createdAt: 100, sessions: [], lastPostAt: 90 }, []), false);
  assert.equal(isUnread({ id: "th_0000000000000003", createdAt: 100, sessions: [] }, []), false, "no activity reads");
});

test("the bell counts unread threads that are not archived, capped at 99+", () => {
  const threads = [
    { id: "th_0000000000000004", createdAt: 1, sessions: [], lastPostAt: 5 },
    { id: "th_0000000000000005", createdAt: 1, sessions: [], lastPostAt: 5, status: "archived" },
    { id: "th_0000000000000006", createdAt: 1, sessions: [], lastPostAt: 1 },
  ];
  assert.equal(unreadCount(threads, []), 1);
  assert.equal(BELL_CAP, 99);
  assert.equal(bellBadge(0), "0");
  assert.equal(bellBadge(99), "99");
  assert.equal(bellBadge(100), "99+");
});

test("threadGroups flags each row it places", () => {
  const agents = [{ id: lead, peer: "claude", lastActivityAt: NOW }];
  const groups = threadGroups([
    { id: "th_0000000000000007", title: "Busy", status: "active", sessions: [lead], createdAt: NOW - 9, lastPostAt: null },
    { id: "th_0000000000000008", title: "Quiet", status: "active", sessions: [], createdAt: NOW - 9, lastPostAt: null, seenAt: NOW },
  ], agents, NOW);
  const rows = Object.values(groups).flat();
  assert.equal(rows.find(row => row.id === "th_0000000000000007").unread, true);
  assert.equal(rows.find(row => row.id === "th_0000000000000008").unread, false);
});

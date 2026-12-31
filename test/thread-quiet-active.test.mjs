// An idle session the runner holds stays online for its next message; that alone keeps no thread active (docs/threads.md "Status").
import assert from "node:assert/strict";
import { test } from "node:test";
import { quietThreads } from "../lib/quiet-threads.ts";
import { inactiveThreads, threadGroups } from "../web/lib/thread-groups.ts";

const HOUR = 3_600_000, DAY = 24 * HOUR, NOW = Date.UTC(2026, 11, 30, 12);
const held = (more) => ({ id: "opencode#1", harness: "opencode", event: "owned", online: true, runnerStatus: "idle", seenAt: NOW - HOUR, lastActivityAt: NOW - 6 * DAY, ...more });
const thread = (more) => ({ id: "t", title: "Fix the login", status: "active", sessions: ["opencode#1"], updatedAt: NOW - 6 * DAY, ...more });
const groupOf = (row, agents) => Object.entries(threadGroups([row], agents, NOW)).find(([, rows]) => rows.length)[0];

test("a thread nobody used for a day is settled though the runner still holds its session", () => {
  assert.equal(groupOf(thread(), [held()]), "settled");
  assert.equal(groupOf(thread(), [held({ harness: "claude", event: "Stop", runnerStatus: undefined })]), "settled");
  assert.equal(groupOf(thread({ sessions: [] }), []), "settled");
});

test("recent use or running work keeps it out of Settled", () => {
  assert.equal(groupOf(thread({ updatedAt: NOW - HOUR }), [held()]), "active");
  assert.equal(groupOf(thread({ ownPostAt: NOW - HOUR }), [held()]), "active");
  assert.equal(groupOf(thread(), [held({ lastActivityAt: NOW - HOUR })]), "active");
  assert.equal(groupOf(thread(), [held({ runnerStatus: "running" })]), "working");
  assert.equal(groupOf(thread({ pinned: true }), [held()]), "pinned");
});

test("an idle session the runner holds blocks neither Archive inactive nor the quiet close; a running or open terminal one does", () => {
  const old = thread({ updatedAt: NOW - 8 * DAY }), idle = held({ lastActivityAt: NOW - 8 * DAY });
  const quiet = (session) => quietThreads({ threads: [old], sessions: [session], tasks: [] }, NOW, 7 * DAY).length;
  assert.equal(inactiveThreads([old], [idle], NOW).length, 1);
  assert.equal(quiet(idle), 1);
  assert.equal(quiet({ ...idle, runnerStatus: "running" }), 0);
  assert.equal(quiet({ ...idle, lastActivityAt: NOW - DAY }), 0);
  assert.equal(quiet({ ...idle, event: "Stop", runnerStatus: undefined }), 0);
});

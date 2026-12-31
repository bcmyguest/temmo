// Closing after a quiet week (docs/threads.md "Closing"): what keeps a thread open, helpers in other projects included.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { DAY_MS } from "../lib/archive-idle.ts";
import { runIdleSweep } from "../lib/archive-idle-sweep.ts";
import { parentsOfBusy, quietThreads } from "../lib/quiet-threads.ts";
import { newestSeen, seenFile, threadSeen } from "../lib/thread-seen.ts";
import { tempDir } from "./helpers/tmp.mjs";

const NOW = 1_800_000_000_000;
const WEEK = 7 * DAY_MS;
const OLD = NOW - 8 * DAY_MS;
const quiet = (session, { thread = {}, tasks = [], seen } = {}) => quietThreads({
  threads: [{ id: "t", status: "active", updatedAt: OLD, sessions: ["a"], ...thread }], sessions: [{ id: "a", online: false, seenAt: OLD, ...session }], tasks, seen,
}, NOW, WEEK).length === 1;

test("a thread is quiet only when its sessions did nothing all week", () => {
  assert.equal(quiet({}), true);
  assert.equal(quiet({ seenAt: NOW - DAY_MS, event: "SessionEnd" }), false);
  assert.equal(quiet({ seenAt: NOW - DAY_MS, event: "owned" }), true);
  assert.equal(quiet({ online: true }), false);
  assert.equal(quiet({}, { thread: { pinned: true } }), false);
  assert.equal(quiet({}, { thread: { updatedAt: NOW - DAY_MS } }), false);
  assert.equal(quiet({}, { tasks: [{ owner: "a", status: "open", question: { by: "a" } }] }), false);
});

test("a failure holds the thread until somebody opened it after it failed", () => {
  const crash = { offlineReason: "exited with code 1", offlineAt: OLD };
  assert.equal(quiet(crash), false);
  assert.equal(quiet(crash, { seen: new Map([["t", OLD - 1]]) }), false);
  assert.equal(quiet(crash, { seen: new Map([["t", OLD + 1]]) }), true);
});

test("the newest time counts whoever opened the thread", (t) => {
  const file = seenFile(tempDir(t, "temmo-quiet-seen-"), "demo");
  assert.equal(newestSeen(file).size, 0);
  threadSeen(file).mark("operator", "t", 5);
  threadSeen(file).mark("octocat", "t", 9);
  assert.deepEqual([...newestSeen(file)], [["t", 9]]);
});

test("a busy helper holds every thread above it, in any project", () => {
  const thread = (id, parentThreadId, sessions = []) => ({ id, status: "active", updatedAt: OLD, parentThreadId, sessions });
  const held = parentsOfBusy([
    { threads: [thread("top"), thread("alone")], sessions: [], tasks: [] },
    { threads: [thread("middle", "top"), thread("low", "middle", ["b"])], sessions: [{ id: "b", online: true }], tasks: [] },
  ], NOW, WEEK);
  assert.deepEqual([...held].sort(), ["middle", "top"]);
});

test("the sweep closes a quiet thread with its reason, and leaves one with a helper at work or a recent post", async (t) => {
  const root = tempDir(t, "temmo-quiet-");
  const env = { HOME: path.join(root, "home"), XDG_CONFIG_HOME: path.join(root, "config"), TEMMO_STATE_DIR: path.join(root, "state") };
  mkdirSync(path.join(env.XDG_CONFIG_HOME, "temmo"), { recursive: true });
  writeFileSync(path.join(env.XDG_CONFIG_HOME, "temmo", "defaults.json"), JSON.stringify({ archiveIdleSweep: true }));
  const threads = {
    demo: ["quiet", "helped", "posted"].map(id => ({ id, title: id, status: "active", updatedAt: OLD, sessions: [] })),
    other: [{ id: "helper", title: "helper", status: "active", updatedAt: OLD, parentThreadId: "helped", sessions: ["b"] }],
  };
  const updates = [];
  const client = { list: async project => threads[project], get: async () => null, update: async (id, fields) => { updates.push([id, fields]); return { updatedAt: NOW }; } };
  const out = await runIdleSweep({ env, now: () => NOW, projects: ["demo", "other"].map(project => ({ project, peers: [] })), deps: {
    client: () => client, sessions: cfg => cfg.project === "other" ? [{ id: "b", online: true }] : [], tasks: () => [], send: async () => {},
    newest: async (_cfg, id) => ({ at: id === "posted" ? NOW - DAY_MS : 0, own: true }),
  } });
  assert.equal(out.ran, true);
  assert.deepEqual(updates, [["quiet", { status: "archived", closedReason: "quiet" }]]);
});

// The first pass after an upgrade (docs/threads.md "Closing"): what was finished before it stays, and what holds a thread open.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DAY_MS } from "../lib/archive-idle.ts";
import { archiveIdleTick, sweepProject } from "../lib/archive-idle-sweep.ts";
import { closingSince, sinceFile } from "../lib/closing-since.ts";
import { REST_MS, closingPlan, createThreadClosing } from "../web/server/thread-closing.ts";
import { setWatch, watchFile } from "../web/server/thread-watch.ts";
import { tempDir } from "./helpers/tmp.mjs";

const NOW = 1_800_000_000_000;
const WEEK = 7 * DAY_MS;
const iso = at => new Date(at).toISOString();
const thread = (id, more = {}) => ({ id, title: id, status: "active", createdAt: NOW - 1e8, updatedAt: NOW - 1e8, seenAt: NOW, worktree: "/repo/demo/tree", branch: `fix/${id}`, sessions: ["claude#1"], prs: [], ...more });
const project = (threads, more = {}) => ({ project: "demo", root: "/repo/demo", threads, agents: [{ id: "claude#1", online: true, lastActivityAt: NOW - REST_MS }], items: [], branches: new Map(), folders: new Map(), liveRuns: new Set(), watched: new Set(), client: {}, refresh: async () => {}, ...more });
const MERGED = [{ number: 7, state: "merged" }];

test("the moment is recorded once and survives a restart; an unreadable one starts again now", (t) => {
  const env = { HOME: tempDir(t, "temmo-since-"), TEMMO_STATE_DIR: tempDir(t, "temmo-since-state-") };
  assert.equal(closingSince(env, 5), 5);
  assert.equal(closingSince(env, 9), 5);
  writeFileSync(sinceFile(env), "{");
  assert.equal(closingSince(env, 11), 11);
  assert.equal(closingSince(env, 12), 11);
});

test("the timer closes only what merged after the moment, and leaves a merge it cannot date", async () => {
  const closed = [];
  const threads = [thread("before"), thread("after"), thread("undated", { prs: [{ number: 3, state: "merged" }] })];
  const client = { attachPr: async (id, pr) => ({ prs: [pr] }), update: async id => { closed.push(id); } };
  const found = (number, name, at) => ({ number, url: `https://example.invalid/${number}`, state: "MERGED", headRefName: `fix/${name}`, baseRefName: "main", mergedAt: iso(at) });
  const pass = since => createThreadClosing({ enabled: () => true, since: () => since, trees: async () => new Map(), now: () => NOW, projects: () => [project(threads, { client })],
    prs: async () => [found(1, "before", NOW - 5000), found(2, "after", NOW - 1000)] }).pass();
  await pass(NOW - 2000);
  assert.deepEqual(closed, ["after"]);
});

test("a moment that cannot be recorded closes nothing", async () => {
  const calls = [], lines = [];
  await createThreadClosing({ enabled: () => true, since: () => { throw new Error("read-only"); }, now: () => NOW, log: line => lines.push(line), prs: async () => [],
    projects: () => [project([thread("t", { prs: MERGED })], { client: { update: async id => { calls.push(id); } } })] }).pass();
  assert.deepEqual(calls, []);
  assert.match(lines[0], /read-only/);
});

test("a pinned, watched, waiting or unread thread stays open after its merge, and the plan names why", () => {
  const plan = (more, rest) => closingPlan([project([thread("t", { prs: MERGED, ...more })], rest)], NOW);
  assert.deepEqual(plan().close.map(item => item.id), ["t"]);
  const held = (more, rest) => { const { close, held: all } = plan(more, rest); return [close.length, ...all.map(item => item.hold)]; };
  assert.deepEqual(held({ pinned: true }), [0, "pinned"]);
  assert.deepEqual(held({}, { watched: new Set(["t"]) }), [0, "watched"]);
  assert.deepEqual(held({}, { items: [{ kind: "Question", from: "claude#1" }] }), [0, "waiting"]);
  assert.deepEqual(held({ lastPostAt: NOW - 1000, seenAt: NOW - 2000 }), [0, "unread"]);
  assert.deepEqual(held({ seenAt: NOW - REST_MS - 1 }), [0, "unread"]);
});

test("a watched helper and one with an unread post stay when the thread they helped closes", () => {
  const plan = (helper, watched = []) => closingPlan([project([thread("top", { prs: MERGED }), thread("helper", { parentThreadId: "top", ...helper })], { watched: new Set(watched) })], NOW).close.map(item => item.id);
  assert.deepEqual(plan({}), ["top", "helper"]);
  assert.deepEqual(plan({}, ["helper"]), ["top"]);
  assert.deepEqual(plan({ lastPostAt: NOW - 1000, seenAt: null }), ["top"]);
  // The app shows no unread mark for a helper's own runs, so they hold nothing.
  assert.deepEqual(plan({ seenAt: null }), ["top", "helper"]);
});

/** One project's sweep over these threads; returns what it closed and what held the rest. */
async function sweep(t, threads, { since, watched = [], newest = {}, tasks = [] } = {}) {
  const env = { HOME: tempDir(t, "temmo-sweep-"), XDG_CONFIG_HOME: tempDir(t, "temmo-sweep-config-"), TEMMO_STATE_DIR: tempDir(t, "temmo-sweep-state-") };
  for (const id of watched) setWatch(watchFile(env.TEMMO_STATE_DIR), "demo", id, true, NOW);
  const client = { list: async () => threads, get: async () => null, update: async () => ({ updatedAt: NOW }) };
  const result = await sweepProject({ project: "demo", peers: [] }, { env, now: NOW, deps: { client: () => client, sessions: () => [], tasks: () => tasks, send: async () => {}, since, newest: async (_cfg, id) => newest[id] ?? { at: 0, own: false } } });
  return { closed: result.archived.map(item => item.id), held: Object.fromEntries(result.held.map(item => [item.id, item.hold])) };
}

test("the daily sweep leaves a thread that was quiet before the moment", async (t) => {
  const since = NOW - DAY_MS;
  const threads = [thread("old", { updatedAt: since - WEEK - 1 }), thread("new", { updatedAt: since - WEEK + 1 }), thread("posted", { updatedAt: since - WEEK - 1 })];
  const newest = { posted: { at: since - WEEK + 1, own: true } };
  assert.deepEqual((await sweep(t, threads, { since, newest })).closed, ["new", "posted"]);
  assert.deepEqual((await sweep(t, threads, { newest })).closed, ["old", "new", "posted"]);
});

test("a pinned, watched, waiting or unread thread stays open after a quiet week", async (t) => {
  const old = { updatedAt: NOW - WEEK - 1, createdAt: NOW - 3 * WEEK, seenAt: null };
  const threads = [thread("quiet", old), thread("pinned", { ...old, pinned: true }), thread("watched", old), thread("asked", { ...old, sessions: ["codex#2"] }), thread("posted", old), thread("own", old)];
  const at = NOW - WEEK - 1;
  const out = await sweep(t, threads, { watched: ["watched"], tasks: [{ owner: "codex#2", status: "open", question: { by: "codex#2" } }], newest: { posted: { at, own: false }, own: { at, own: true } } });
  assert.deepEqual(out, { closed: ["quiet", "own"], held: { pinned: "pinned", watched: "watched", asked: "waiting", posted: "unread" } });
});

test("the runner's first tick records the moment, so it closes nothing that was already quiet", async (t) => {
  const env = { HOME: tempDir(t, "temmo-tick-"), XDG_CONFIG_HOME: tempDir(t, "temmo-tick-config-"), TEMMO_STATE_DIR: tempDir(t, "temmo-tick-state-") };
  mkdirSync(join(env.XDG_CONFIG_HOME, "temmo"), { recursive: true });
  writeFileSync(join(env.XDG_CONFIG_HOME, "temmo", "defaults.json"), JSON.stringify({ archiveIdleSweep: true }));
  const before = Date.now();
  await archiveIdleTick({ env, projects: [] })(new Date(), new Date(), { step: async (_name, fn) => fn() });
  assert.ok(closingSince(env) >= before);
});

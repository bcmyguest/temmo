// The daily idle archive sweep (docs/threads.md "Archive idle threads"): the sidebar's rule at archiveIdleDays,
// once a day per project across restarts, a dry run that changes nothing, and one project's failure not stopping others.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DAY_MS, archiveIdleDays, archiveIdleSweepEnabled, readSweepState, writeSweepState } from "../lib/archive-idle.ts";
import { ARCHIVE_IDLE_STEP, archiveIdleTick, runIdleSweep, sweepProject, sweepSummary } from "../lib/archive-idle-sweep.ts";
import { tempDir } from "./helpers/tmp.mjs";

const NOW = 1_800_000_000_000;
const OLD = NOW - 8 * DAY_MS;
const CFG = { project: "demo", url: "http://127.0.0.1:9", token: "t", peers: [] };

// A scratch env with no defaults.json until the test writes one; the state dir starts empty.
function scratch(t, defaults) {
  const root = tempDir(t, "archive-idle-");
  const env = { HOME: join(root, "home"), XDG_CONFIG_HOME: join(root, "config"), TEMMO_STATE_DIR: join(root, "state") };
  mkdirSync(join(env.XDG_CONFIG_HOME, "temmo"), { recursive: true });
  if (defaults) writeFileSync(join(env.XDG_CONFIG_HOME, "temmo", "defaults.json"), JSON.stringify(defaults));
  return env;
}

// Sessions and threads covering every skip rule: pinned, recent, online, running and an open question.
const AGENTS = [
  { id: "a#1", online: true },
  { id: "b#2", online: false },
  { id: "c#3", online: true, runnerStatus: "running" },
];
const THREADS = [
  { id: "th_old", title: "old", status: "active", updatedAt: OLD, sessions: ["b#2"] },
  { id: "th_pinned", title: "pinned", status: "active", pinned: true, updatedAt: OLD, sessions: ["b#2"] },
  { id: "th_recent", title: "recent", status: "active", updatedAt: NOW - DAY_MS, sessions: ["b#2"] },
  { id: "th_online", title: "online", status: "active", updatedAt: OLD, sessions: ["a#1"] },
  { id: "th_running", title: "running", status: "active", updatedAt: OLD, sessions: ["c#3"] },
  { id: "th_question", title: "question", status: "active", updatedAt: OLD, sessions: ["d#4"] },
];
const TASKS = [{ id: "t1", owner: "d#4", status: "open", question: { by: "d#4" } }];

// An in-memory thread store: list leaves archived rows out, update stamps the row and returns it.
function fakeClient(threads = THREADS) {
  const rows = new Map(threads.map((thread) => [thread.id, { ...thread }]));
  const calls = [];
  return {
    calls,
    rows,
    list: async () => { calls.push("list"); return [...rows.values()].filter((row) => row.status !== "archived"); },
    update: async (id, fields) => { calls.push(`update:${id}`); const row = rows.get(id); row.status = fields.status; row.updatedAt += 1000; return { ...row }; },
    get: async (id) => { const row = rows.get(id); if (!row) throw new Error("Unknown thread"); return { ...row }; },
  };
}

function deps(client, sent = []) {
  return { client: () => client, sessions: () => AGENTS, tasks: () => TASKS, send: async (_cfg, body) => { sent.push(body); } };
}

test("a sweep archives only what the shared rule leaves, records the stamp and posts one summary", async (t) => {
  const env = scratch(t, { archiveIdleSweep: true });
  const client = fakeClient();
  const sent = [];
  const result = await sweepProject(CFG, { env, now: NOW, deps: deps(client, sent) });
  assert.deepEqual(result.archived.map((item) => item.id), ["th_old"]);
  assert.equal(result.archived[0].status, "active");
  const row = await client.get("th_old");
  assert.equal(row.status, "archived");
  // The record carries the stamp the archive wrote, so undo can tell a touched thread from this sweep's.
  assert.equal(result.archived[0].updatedAt, row.updatedAt);
  const state = readSweepState(env);
  assert.equal(state.demo.at, NOW);
  assert.deepEqual(state.demo.archived.map((item) => item.id), ["th_old"]);
  assert.deepEqual(sent, ["archive-idle: archived 1 thread idle for 7+ days; undo with temmo thread archive-idle --undo"]);
});

test("a project is swept once a day even across restarts", async (t) => {
  const env = scratch(t, { archiveIdleSweep: true });
  const client = fakeClient();
  const d = deps(client);
  assert.ok(await sweepProject(CFG, { env, now: NOW, deps: d }));
  // A restart reads the same state file: a second pass the same day finds the project already swept.
  assert.equal(await sweepProject(CFG, { env, now: NOW + 60_000, deps: d }), null);
  // The next day the sweep runs again; nothing is idle now, so it records an empty pass and posts nothing.
  const sent = [];
  const again = await sweepProject(CFG, { env, now: NOW + DAY_MS, deps: { ...d, send: async (_cfg, body) => { sent.push(body); } } });
  assert.deepEqual(again.archived, []);
  assert.equal(readSweepState(env).demo.at, NOW + DAY_MS);
  assert.deepEqual(sent, []);
});

test("a dry run reports without archiving, recording or posting", async (t) => {
  const env = scratch(t, { archiveIdleSweep: true });
  const client = fakeClient();
  const sent = [];
  const result = await sweepProject(CFG, { env, now: NOW, deps: { ...deps(client, sent), dryRun: true } });
  assert.equal(result.dryRun, true);
  assert.deepEqual(result.archived.map((item) => item.id), ["th_old"]);
  // A dry run keeps the pre-archive stamp: nothing was archived, so nothing stamped it.
  assert.equal(result.archived[0].updatedAt, OLD);
  assert.deepEqual(client.calls, ["list"]);
  assert.deepEqual(readSweepState(env), {});
  assert.deepEqual(sent, []);
  assert.notEqual((await client.get("th_old")).status, "archived");
});

test("archiveIdleDays defaults to 7 and 0 turns the sweep off", (t) => {
  assert.equal(archiveIdleDays(scratch(t)), 7);
  assert.equal(archiveIdleSweepEnabled(scratch(t)), false);
  const off = scratch(t, { archiveIdleSweep: true, archiveIdleDays: 0 });
  assert.equal(archiveIdleDays(off), 0);
  assert.equal(archiveIdleSweepEnabled(off), true);
});

test("a sweep does nothing while archiveIdleDays is 0", async (t) => {
  const env = scratch(t, { archiveIdleSweep: true, archiveIdleDays: 0 });
  const client = fakeClient();
  assert.equal(await sweepProject(CFG, { env, now: NOW, deps: deps(client) }), null);
  assert.deepEqual(client.calls, []);
});

test("runIdleSweep stays off until defaults.json enables it", async (t) => {
  const out = await runIdleSweep({ env: scratch(t), projects: [CFG], deps: deps(fakeClient()) });
  assert.deepEqual(out, { ran: false, swept: [] });
});

test("one project's failure does not stop the others", async (t) => {
  const env = scratch(t, { archiveIdleSweep: true });
  const lines = [];
  const client = fakeClient();
  const out = await runIdleSweep({
    env,
    now: () => NOW,
    log: (line) => lines.push(line),
    projects: [{ project: "bad", url: CFG.url, token: "t", peers: [] }, CFG],
    deps: { ...deps(client), client: (cfg) => { if (cfg.project === "bad") throw new Error("bus down"); return client; } },
  });
  assert.equal(out.ran, true);
  assert.deepEqual(out.swept.map((item) => item.project), ["demo"]);
  assert.deepEqual(lines, ["bad: archive-idle failed: bus down"]);
  assert.deepEqual(readSweepState(env).demo.archived.map((item) => item.id), ["th_old"]);
});

test("the summary line names the count", () => {
  assert.equal(sweepSummary(3, 7), "archive-idle: archived 3 threads idle for 7+ days; undo with temmo thread archive-idle --undo");
  assert.equal(sweepSummary(1, 1), "archive-idle: archived 1 thread idle for 1+ day; undo with temmo thread archive-idle --undo");
});

test("the tick runs one checkpointed step and stamps the result", async (t) => {
  const env = scratch(t, { archiveIdleSweep: true });
  const steps = [];
  const wf = { step: async (name, fn) => { steps.push(name); return fn(); } };
  const result = await archiveIdleTick({ env, projects: [CFG] })(new Date(NOW), new Date(NOW + 5), wf);
  assert.deepEqual(steps, [ARCHIVE_IDLE_STEP]);
  assert.equal(result.ran, true);
  assert.equal(result.scheduledTime, new Date(NOW).toISOString());
  assert.equal(result.actualTime, new Date(NOW + 5).toISOString());
});

test("a cut sweep is not re-run", async (t) => {
  const wf = { step: async (_name, _fn, opts) => opts.onCut() };
  const result = await archiveIdleTick({ env: scratch(t) })(new Date(NOW), new Date(NOW), wf);
  assert.equal(result.cut, "runner restarted during the sweep; not re-run");
});

test("a sweep that fails halfway still records what it archived", async (t) => {
  const env = scratch(t, { archiveIdleSweep: true });
  const client = fakeClient([
    { id: "th_first", title: "first", status: "active", updatedAt: OLD, sessions: ["b#2"] },
    { id: "th_second", title: "second", status: "active", updatedAt: OLD, sessions: ["b#2"] },
  ]);
  const realUpdate = client.update;
  let updates = 0;
  client.update = async (id, fields) => {
    if (++updates === 2) throw new Error("bus down");
    return realUpdate(id, fields);
  };
  await assert.rejects(() => sweepProject(CFG, { env, now: NOW, deps: deps(client) }), /bus down/);
  // The record was saved after the first archive, so --undo can still restore that thread.
  const state = readSweepState(env);
  assert.deepEqual(state.demo.archived.map((item) => item.id), ["th_first"]);
});

test("an empty sweep keeps the earlier archived list and the time it was archived", async (t) => {
  const env = scratch(t, { archiveIdleSweep: true });
  const client = fakeClient();
  assert.ok(await sweepProject(CFG, { env, now: NOW, deps: deps(client) }));
  // The next day nothing is idle: the pass refreshes the gate but the earlier sweep stays undoable, with its own time.
  const again = await sweepProject(CFG, { env, now: NOW + DAY_MS, deps: deps(client) });
  assert.deepEqual(again.archived, []);
  const state = readSweepState(env);
  assert.equal(state.demo.at, NOW + DAY_MS);
  assert.deepEqual(state.demo.archived.map((item) => item.id), ["th_old"]);
  assert.equal(state.demo.archivedAt, NOW);
});

test("the once-a-day gate is 23 hours, so an early timer still runs the next sweep", async (t) => {
  const env = scratch(t, { archiveIdleSweep: true });
  const client = fakeClient();
  const d = deps(client);
  assert.ok(await sweepProject(CFG, { env, now: NOW, deps: d }));
  // A second sweep 5 ms short of 24 hours runs: the gate is 23 hours, not a whole day.
  const again = await sweepProject(CFG, { env, now: NOW + DAY_MS - 5, deps: d });
  assert.deepEqual(again.archived, []);
  assert.equal(readSweepState(env).demo.at, NOW + DAY_MS - 5);
});

test("concurrent writers of different projects keep each other's records", async (t) => {
  const env = scratch(t, { archiveIdleSweep: true });
  // The CLI recorded another project's sweep first; the runner's write must not drop it.
  writeSweepState({ other: { at: NOW, archived: [{ id: "th_x", title: "x", status: "active", updatedAt: OLD }] } }, env);
  const client = fakeClient();
  await sweepProject(CFG, { env, now: NOW, deps: deps(client) });
  const state = readSweepState(env);
  assert.deepEqual(state.other.archived.map((item) => item.id), ["th_x"]);
  assert.deepEqual(state.demo.archived.map((item) => item.id), ["th_old"]);
});

test("a record another writer moves during the sweep survives the sweep's own write", async (t) => {
  const env = scratch(t, { archiveIdleSweep: true });
  // Another project's record exists before the sweep, so the sweep holds an older copy of it in memory.
  writeSweepState({ other: { at: NOW, archived: [] } }, env);
  const client = fakeClient();
  const realUpdate = client.update;
  client.update = async (id, fields) => {
    const row = await realUpdate(id, fields);
    // Mid-sweep, another writer moves that project's record forward.
    writeSweepState({ other: { at: NOW + 60_000, archived: [] } }, env);
    return row;
  };
  await sweepProject(CFG, { env, now: NOW, deps: deps(client) });
  const state = readSweepState(env);
  // The sweep's write carries only its own project: the newer record survives, not the sweep's older copy.
  assert.equal(state.other.at, NOW + 60_000);
  assert.deepEqual(state.demo.archived.map((item) => item.id), ["th_old"]);
});

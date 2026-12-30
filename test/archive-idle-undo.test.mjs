// Undo of one recorded idle sweep (docs/threads.md "Archive idle threads"): restores exactly the threads the sweep
// archived, leaves alone a thread touched since, and keeps the sweep's time with an emptied list.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readSweepState, writeSweepState } from "../lib/archive-idle.ts";
import { undoIdleSweep } from "../lib/archive-idle-undo.ts";
import { tempDir } from "./helpers/tmp.mjs";

const NOW = 1_800_000_000_000;
const CFG = { project: "demo" };

// A scratch env like the sweep tests': no defaults.json and a state dir the record seeds.
function scratch(t) {
  const root = tempDir(t, "archive-idle-undo-");
  const env = { HOME: join(root, "home"), XDG_CONFIG_HOME: join(root, "config"), TEMMO_STATE_DIR: join(root, "state") };
  mkdirSync(join(env.XDG_CONFIG_HOME, "temmo"), { recursive: true });
  return env;
}

// Seeds the state file with one project's sweep record, as the sweep leaves it behind.
function seed(t, archived) {
  const env = scratch(t);
  writeSweepState({ demo: { at: NOW, archived } }, env);
  return env;
}

// An in-memory thread store: get returns the row or throws, update stamps the row and returns it.
function fakeClient(rows = []) {
  const db = new Map(rows.map((row) => [row.id, { ...row }]));
  return {
    db,
    list: async () => [...db.values()],
    get: async (id) => { const row = db.get(id); if (!row) throw new Error("Unknown thread"); return { ...row }; },
    update: async (id, fields) => { const row = db.get(id); row.status = fields.status; row.updatedAt += 1000; return { ...row }; },
  };
}

const depsFor = (client) => ({ client: () => client });

test("undo restores exactly the sweep's threads and keeps the time with an emptied list", async (t) => {
  const env = seed(t, [
    { id: "a", title: "A", status: "active", updatedAt: 100 },
    { id: "b", title: "B", status: "archived", updatedAt: 200 },
  ]);
  const client = fakeClient([
    { id: "a", title: "A", status: "archived", updatedAt: 100 },
    { id: "b", title: "B", status: "archived", updatedAt: 200 },
    { id: "c", title: "C", status: "archived", updatedAt: 300 },
  ]);
  const result = await undoIdleSweep(CFG, { env, deps: depsFor(client) });
  assert.deepEqual(result.restored.map((item) => item.id), ["a", "b"]);
  assert.deepEqual(result.skipped, []);
  // Matching threads are back to their pre-archive status; c was not in the record and stays archived.
  assert.equal(client.db.get("a").status, "active");
  assert.equal(client.db.get("b").status, "archived");
  assert.equal(client.db.get("c").status, "archived");
  // Undo keeps the sweep's time and empties the list: the project still counts as swept, one undo per sweep.
  assert.deepEqual(readSweepState(env), { demo: { at: NOW, archived: [] } });
});

test("a thread touched since the sweep stays archived and is named as skipped", async (t) => {
  const env = seed(t, [{ id: "a", title: "A", status: "active", updatedAt: 100 }]);
  // The archive wrote stamp 100; the thread now carries 101, so something touched it since.
  const client = fakeClient([{ id: "a", title: "A", status: "archived", updatedAt: 101 }]);
  const result = await undoIdleSweep(CFG, { env, deps: depsFor(client) });
  assert.deepEqual(result.restored, []);
  assert.deepEqual(result.skipped.map((item) => item.id), ["a"]);
  assert.equal(client.db.get("a").status, "archived");
  assert.deepEqual(readSweepState(env), { demo: { at: NOW, archived: [] } });
});

test("gone and already-active threads are skipped while the rest are restored", async (t) => {
  const env = seed(t, [
    { id: "gone", title: "G", status: "active", updatedAt: 1 },
    { id: "live", title: "L", status: "active", updatedAt: 2 },
    { id: "ok", title: "O", status: "active", updatedAt: 3 },
  ]);
  // "gone" is no longer in the store; "live" was restored by hand and is active again.
  const client = fakeClient([
    { id: "live", title: "L", status: "active", updatedAt: 2 },
    { id: "ok", title: "O", status: "archived", updatedAt: 3 },
  ]);
  const result = await undoIdleSweep(CFG, { env, deps: depsFor(client) });
  assert.deepEqual(result.restored.map((item) => item.id), ["ok"]);
  assert.deepEqual(result.skipped.map((item) => item.id), ["gone", "live"]);
  assert.equal(client.db.get("ok").status, "active");
  assert.deepEqual(readSweepState(env), { demo: { at: NOW, archived: [] } });
});

test("an undo of an already-empty list changes no thread and keeps the record", async (t) => {
  const env = seed(t, []);
  const client = fakeClient([{ id: "a", title: "A", status: "archived", updatedAt: 100 }]);
  const result = await undoIdleSweep(CFG, { env, deps: depsFor(client) });
  assert.deepEqual(result.restored, []);
  assert.deepEqual(result.skipped, []);
  assert.equal(client.db.get("a").status, "archived");
  assert.deepEqual(readSweepState(env), { demo: { at: NOW, archived: [] } });
});

test("an unrecorded project reports no record and changes no thread", async (t) => {
  const env = scratch(t);
  const client = fakeClient([{ id: "a", title: "A", status: "archived", updatedAt: 100 }]);
  const result = await undoIdleSweep(CFG, { env, deps: depsFor(client) });
  assert.equal(result.record, null);
  assert.deepEqual(result.restored, []);
  assert.equal(client.db.get("a").status, "archived");
});

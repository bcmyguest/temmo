// A lane takes the first decided, unowned task in priority order, whatever its run field names; its claim writes the claiming run.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { addTask, createFileBackend, taskStoreFile, writeStore } from "../lib/tasks.ts";
import { listTasks } from "../lib/surfaces/task-view.ts";
import { updateTask } from "../lib/surfaces/task-view.ts";
import { tempDir } from "./helpers/tmp.mjs";

const LANE = "claude#0123456789abcdef";
const OTHER = "claude#fedcba9876543210";
const FACTORY_RUN = "mxqwwj9x9b0318";

function doc() {
  const d = { v: 1, tasks: [] };
  addTask(d, { id: "p2-ready", title: "Ready P2", status: "decided", priority: "P2" }, 1);
  addTask(d, { id: "p0-run-named", title: "Blocked by a run name", status: "decided", priority: "P0", run: FACTORY_RUN }, 2);
  return d;
}

function setup(t) {
  const home = tempDir(t, "temmo-lane-order-");
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"), XDG_STATE_HOME: join(home, "state") };
  const file = taskStoreFile("demo", env);
  writeStore(file, doc());
  return { env, backend: createFileBackend(file) };
}

const cfgOf = (address) => ({ project: "demo", peer: address.split("#")[0], session: address.split("#")[1] });

test("the lane's list puts a decided P0 whose run names the live factory run before a decided P2", () => {
  const { tasks } = listTasks(doc().tasks, { status: "decided" });
  assert.deepEqual(tasks.map((task) => task.id), ["p0-run-named", "p2-ready"]);
});

test("a lane claims that P0: the run field does not refuse it, and the claim writes the claiming run in the same write", async (t) => {
  const { env, backend } = setup(t);
  const { task } = await updateTask(cfgOf(LANE), { id: "p0-run-named", owner: LANE, status: "building", run: "mxrzgldja09a21" }, env);
  assert.deepEqual([task.owner, task.status, task.run], [LANE, "building", "mxrzgldja09a21"]);
  assert.equal(backend.get("p0-run-named").run, "mxrzgldja09a21");
});

test("a refused claim writes no run: the held task keeps its run and owner", async (t) => {
  const { env, backend } = setup(t);
  await updateTask(cfgOf(LANE), { id: "p0-run-named", owner: LANE, status: "building", run: "mxrzgldja09a21" }, env);
  await assert.rejects(updateTask(cfgOf(OTHER), { id: "p0-run-named", owner: OTHER, status: "building", run: "mxrmkuqc38e9d9" }, env), /claimed by/);
  const stored = backend.get("p0-run-named");
  assert.deepEqual([stored.owner, stored.run], [LANE, "mxrzgldja09a21"]);
});

test("the factory lane prompt says a decided task's run field does not make it taken, and the claim names the lane's run", () => {
  const dot = readFileSync(join(import.meta.dirname, "..", "lib", "team-templates", "factory", "team.dot"), "utf8");
  const lane = /lane \[[^\n]*prompt="([^"]*)"/.exec(dot)?.[1] ?? "";
  assert.match(lane, /priority order \(P0, P1, P2\)/);
  assert.match(lane, /run field[^.]*does not/);
  assert.match(lane, /owner=you, status=building, run=/);
});

// A decided P0 that names the live factory run is claimable: it lists first, and a lane's claim keeps the run on the task.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { addTask, createFileBackend, taskStoreFile, writeStore } from "../lib/tasks.ts";
import { listTasks, updateTask } from "../lib/surfaces/task-view.ts";
import { tempDir } from "./helpers/tmp.mjs";

const FACTORY = "mxqwwj9x9b0318";
const LANE = "claude#4a9c6bb78fa38a97";

function doc() {
  const d = { v: 1, tasks: [] };
  addTask(d, { id: "urgent", title: "Urgent", status: "decided", priority: "P0" }, 1);
  addTask(d, { id: "routine", title: "Routine", status: "decided", priority: "P2" }, 2);
  d.tasks[0].run = FACTORY;
  return d;
}

function setup(t) {
  const home = tempDir(t, "temmo-lane-claim-");
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"), XDG_STATE_HOME: join(home, "state") };
  const file = taskStoreFile("demo", env);
  writeStore(file, doc());
  return { env, backend: createFileBackend(file) };
}

const cfgOf = (address) => ({ project: "demo", peer: address.split("#")[0], session: address.split("#")[1] });

test("a decided P0 that names the live factory run lists before a decided P2", () => {
  const d = doc();
  const rows = listTasks(d.tasks, { status: "decided" }).tasks;
  assert.deepEqual(rows.map((row) => row.id), ["urgent", "routine"]);
  assert.equal(rows[0].run, FACTORY);
});

test("a lane's claim of that P0 keeps the factory run on the task", async (t) => {
  const { env, backend } = setup(t);
  await updateTask(cfgOf(LANE), { id: "urgent", owner: LANE, status: "building", run: FACTORY }, env);
  const stored = backend.get("urgent");
  assert.deepEqual([stored.owner, stored.status, stored.run], [LANE, "building", FACTORY]);
});

test("the factory lane prompt claims by priority, whatever a task's run field says, and writes its run on the claim", () => {
  const dot = readFileSync(new URL("../lib/team-templates/factory/team.dot", import.meta.url), "utf8");
  const lane = /lane \[[^\]]*prompt="([^"]*)"/.exec(dot)?.[1] ?? "";
  assert.match(lane, /in priority order \(P0 first, whatever its run field says\)/);
  assert.match(lane, /task_update owner=you, status=building, run=<this factory run's id>/);
});

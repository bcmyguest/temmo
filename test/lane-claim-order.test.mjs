// A lane takes the first decided, unowned task in priority order, whatever its run field names; the claim writes the claiming run into task.run.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { addTask, claimTask, createFileBackend, taskStoreFile, writeStore } from "../lib/tasks.ts";
import { listTasks, updateTask } from "../lib/surfaces/task-view.ts";
import { tempDir } from "./helpers/tmp.mjs";

const LIVE_FACTORY_RUN = "mxqwwj9x9b0318";
const LANE_RUN = "mxsbgay56cd5d3";
const LANE = "claude#0123456789abcdef";

function seed() {
  const doc = { v: 1, tasks: [] };
  addTask(doc, { id: "urgent", title: "Urgent", status: "decided", priority: "P0", run: LIVE_FACTORY_RUN }, 1);
  addTask(doc, { id: "later", title: "Later", status: "decided", priority: "P2" }, 2);
  return doc;
}

// The lane's pick: the first decided task no lane owns, in listTasks order (priority, then status, then recency).
function pick(tasks) {
  return listTasks(tasks, { status: "decided" }).tasks.find((task) => !task.owner)?.id;
}

test("a decided P0 whose run names a live factory run is picked before a decided P2", () => {
  const doc = seed();
  assert.equal(pick(doc.tasks), "urgent");
});

test("claimTask writes the claiming run into task.run, replacing the run the task named", () => {
  const doc = seed();
  const task = claimTask(doc, "urgent", LANE, 3, LANE_RUN);
  assert.deepEqual([task.owner, task.status, task.run], [LANE, "building", LANE_RUN]);
});

test("a lane's task_update claim of the P0 writes the claiming run, and the P2 stays decided", async (t) => {
  const home = tempDir(t, "temmo-lane-claim-");
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"), XDG_STATE_HOME: join(home, "state") };
  const file = taskStoreFile("demo", env);
  writeStore(file, seed());
  const cfg = { project: "demo", peer: "claude", session: "0123456789abcdef" };
  const id = pick(createFileBackend(file).list());
  assert.equal(id, "urgent");
  const { task } = await updateTask(cfg, { id, owner: LANE, status: "building", run: LANE_RUN }, env);
  assert.deepEqual([task.owner, task.status, task.run], [LANE, "building", LANE_RUN]);
  const later = createFileBackend(file).get("later");
  assert.deepEqual([later.status, later.owner], ["decided", undefined]);
});

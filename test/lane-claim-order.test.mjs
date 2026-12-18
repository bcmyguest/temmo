// A lane takes the first decided, unowned task in priority order, whatever its run field names; the claim writes the claiming run into task.run.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { addTask, createFileBackend, taskStoreFile, writeStore } from "../lib/tasks.ts";
import { getPattern } from "../lib/catalog/patterns.ts";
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

function setup(t) {
  const home = tempDir(t, "temmo-lane-claim-");
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"), XDG_STATE_HOME: join(home, "state") };
  const file = taskStoreFile("demo", env);
  writeStore(file, seed());
  return { env, file, cfg: { project: "demo", peer: "claude", session: "0123456789abcdef" } };
}

// The lane's pick: the first decided task no lane owns, in listTasks order (priority, then status, then recency).
const pick = (tasks) => listTasks(tasks, { status: "decided" }).tasks.find((task) => !task.owner)?.id;

test("a decided P0 whose run names a live factory run is picked before a decided P2", () => {
  assert.equal(pick(seed().tasks), "urgent");
});

test("a lane's task_update claim of the P0 writes the claiming run, and the P2 stays decided", async (t) => {
  const { env, file, cfg } = setup(t);
  const id = pick(createFileBackend(file).list());
  assert.equal(id, "urgent");
  const { task } = await updateTask(cfg, { id, owner: LANE, status: "building", run: LANE_RUN }, env);
  assert.deepEqual([task.owner, task.status, task.run], [LANE, "building", LANE_RUN]);
  const later = createFileBackend(file).get("later");
  assert.deepEqual([later.status, later.owner], ["decided", undefined]);
});

test("the lane prompt says only building or review holds a task, and a decided unowned task is claimable whatever its run says", (t) => {
  const home = tempDir(t, "temmo-lane-prompt-");
  const pattern = getPattern({ project: "demo", root: home, peers: ["claude"] }, "factory", { HOME: home });
  const lane = JSON.stringify(pattern.roles.find((role) => role.id === "lane"));
  assert.match(lane, /only an owner in building or review holds a task/i);
  assert.match(lane, /a decided unowned task is claimable whatever its run field says/);
});

test("the feature engineer records its own feature run id on its task before it builds", (t) => {
  const home = tempDir(t, "temmo-feature-prompt-");
  const pattern = getPattern({ project: "demo", root: home, peers: ["claude"] }, "feature", { HOME: home });
  const engineer = JSON.stringify(pattern.roles.find((role) => role.id === "engineer"));
  assert.match(engineer, /task_update run=your feature run id/);
});

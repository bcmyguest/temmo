import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { releaseOrphans } from "../lib/factory-tick.ts";
import { tempDir } from "./helpers/tmp.mjs";

// A lane claim names the claimer's own run in task.run, but a claim can still carry the field of a finished run
// (the factory tick released fresh claims that way). The tick must look at the owner's live role, not task.run alone.
function setup(t, runs) {
  const stateDir = join(tempDir(t, "temmo-factory-owner-"), "state");
  const dir = join(stateDir, "runner", "pattern-runs", "demo");
  mkdirSync(dir, { recursive: true });
  for (const run of runs) writeFileSync(join(dir, `${run.id}.json`), JSON.stringify({ definition: { name: "feature", roles: [], handoffs: [] }, ...run }));
  return { project: "demo", peer: "operator", stateDir, peers: [] };
}

function store(list) {
  const updates = [];
  return { updates, list: () => list, update: async (id, patch) => { updates.push([id, patch]); return {}; } };
}

test("a claim whose task.run names a finished run stays building when its owner holds a role in a live run", async (t) => {
  const cfg = setup(t, [
    { id: "runfail1", status: "failed" },
    { id: "feature02", status: "running", instances: { build: ["claude#9"] } },
  ]);
  const tasks = store([{ id: "a", status: "building", run: "runfail1", owner: "claude#9" }]);
  assert.deepEqual(await releaseOrphans(cfg, tasks), []);
  assert.deepEqual(tasks.updates, []);
});

test("a claim whose task.run names a finished run is still released when its owner's run has ended", async (t) => {
  const cfg = setup(t, [
    { id: "runfail1", status: "failed" },
    { id: "rundone2", status: "done", instances: { build: ["claude#9"] } },
  ]);
  const tasks = store([{ id: "a", status: "building", run: "runfail1", owner: "claude#9" }]);
  assert.deepEqual(await releaseOrphans(cfg, tasks), ["released: a (run runfail1 failed, was building)"]);
  assert.deepEqual(tasks.updates.map(([id, patch]) => [id, patch.status]), [["a", "decided"]]);
});

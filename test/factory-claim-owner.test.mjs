import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { releaseOrphans } from "../lib/factory-tick.ts";
import { tempDir } from "./helpers/tmp.mjs";

// A lane claim names the claimer's live run as the owner's run; task.run may still name the run that finished before it.
function setup(t, runs) {
  const stateDir = join(tempDir(t, "temmo-factory-claim-"), "state");
  const dir = join(stateDir, "runner", "pattern-runs", "demo");
  mkdirSync(dir, { recursive: true });
  for (const [id, run] of Object.entries(runs)) writeFileSync(join(dir, `${id}.json`), JSON.stringify({ id, definition: { name: "feature", roles: [], handoffs: [] }, ...run }));
  return { project: "demo", peer: "operator", stateDir, peers: [] };
}

function store(list) {
  const updates = [];
  return { updates, list: () => list, update: async (id, patch) => { updates.push([id, patch]); return {}; } };
}

test("a building task claimed by a session in a live run stays building when task.run names a finished run", async (t) => {
  const cfg = setup(t, {
    rundone1: { status: "done" },
    runlive1: { status: "running", instances: { engineer: ["claude#new"] } },
  });
  const tasks = store([
    { id: "a", status: "building", run: "rundone1", owner: "claude#new" },
    { id: "b", status: "blocked", run: "rundone1", owner: "claude#new" },
  ]);
  assert.deepEqual(await releaseOrphans(cfg, tasks), []);
  assert.deepEqual(tasks.updates, []);
});

test("a building task whose owner holds no role in a live run is still released when its run ended", async (t) => {
  const cfg = setup(t, {
    rundone1: { status: "done" },
    runlive1: { status: "running", instances: { engineer: ["claude#new"] } },
  });
  const tasks = store([{ id: "c", status: "building", run: "rundone1", owner: "claude#gone" }]);
  assert.deepEqual(await releaseOrphans(cfg, tasks), ["released: c (run rundone1 done, was building)"]);
  assert.deepEqual(tasks.updates.map(([id, patch]) => [id, patch.status]), [["c", "decided"]]);
});

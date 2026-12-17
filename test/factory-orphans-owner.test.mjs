import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { releaseOrphans } from "../lib/factory-tick.ts";
import { tempDir } from "./helpers/tmp.mjs";

// A run file for each entry: status and the instances (role -> sessions) it holds.
function setup(t, runs) {
  const stateDir = join(tempDir(t, "temmo-factory-owner-"), "state");
  const dir = join(stateDir, "runner", "pattern-runs", "demo");
  mkdirSync(dir, { recursive: true });
  for (const [id, { status, instances = {} }] of Object.entries(runs)) {
    writeFileSync(join(dir, `${id}.json`), JSON.stringify({ id, status, definition: { name: "feature", roles: [], handoffs: [] }, instances }));
  }
  return { project: "demo", peer: "operator", stateDir, peers: [] };
}

function store(list) {
  const updates = [];
  return { updates, list: () => list, update: async (id, patch) => { updates.push([id, patch]); return {}; } };
}

test("a building task whose owner holds a role in a live run stays building, though its run named in task.run finished", async (t) => {
  const cfg = setup(t, {
    rundone1: { status: "done" },
    runlive1: { status: "running", instances: { builder: ["claude#new"] } },
  });
  const tasks = store([{ id: "t", status: "building", run: "rundone1", owner: "claude#new" }]);
  assert.deepEqual(await releaseOrphans(cfg, tasks), []);
  assert.deepEqual(tasks.updates, []);
});

test("a building task whose owner's run ended is still released", async (t) => {
  const cfg = setup(t, {
    rundone1: { status: "done" },
    runold1: { status: "done", instances: { builder: ["claude#gone"] } },
    runlive1: { status: "running", instances: { builder: ["claude#other"] } },
  });
  const tasks = store([{ id: "t", status: "building", run: "rundone1", owner: "claude#gone" }]);
  assert.deepEqual(await releaseOrphans(cfg, tasks), ["released: t (run rundone1 done, was building)"]);
  assert.deepEqual(tasks.updates.map(([id, patch]) => [id, patch.status]), [["t", "decided"]]);
});

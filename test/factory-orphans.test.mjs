import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { releaseOrphans, wakeFactoryPm } from "../lib/factory-tick.ts";
import { tempDir } from "./helpers/tmp.mjs";

function setup(t, runs) {
  const stateDir = join(tempDir(t, "temmo-factory-orphans-"), "state");
  const dir = join(stateDir, "runner", "pattern-runs", "demo");
  mkdirSync(dir, { recursive: true });
  for (const [id, status] of Object.entries(runs)) writeFileSync(join(dir, `${id}.json`), JSON.stringify({ id, status, definition: { name: "feature", roles: [], handoffs: [] } }));
  return { project: "demo", peer: "operator", stateDir, peers: [] };
}

function store(list) {
  const updates = [];
  return { updates, list: () => list, update: async (id, patch) => { updates.push([id, patch]); return {}; } };
}

test("a building or blocked task whose run is done or failed goes back to decided with a note naming the run", async (t) => {
  const cfg = setup(t, { rundone1: "done", runfail1: "failed", runlive1: "running" });
  const tasks = store([
    { id: "a", status: "building", run: "runfail1", owner: "claude#1" },
    { id: "b", status: "blocked", run: "rundone1", owner: "claude#2" },
    { id: "c", status: "building", run: "runlive1", owner: "claude#3" },
    { id: "d", status: "review", run: "rundone1", owner: "claude#4" },
    { id: "e", status: "building", owner: "claude#5" },
    { id: "f", status: "building", run: "rungone1", owner: "claude#6" },
  ]);
  assert.deepEqual(await releaseOrphans(cfg, tasks), ["released: a (run runfail1 failed, was building)", "released: b (run rundone1 done, was blocked)"]);
  assert.deepEqual(tasks.updates.map(([id, patch]) => [id, patch.status]), [["a", "decided"], ["b", "decided"]]);
  assert.match(tasks.updates[0][1].progress.text, /^released: run runfail1 is failed while this task was building under claude#1; .*team\/runfail1/);
});

test("released tasks wake the PM of each running factory run, and nothing is sent when none were released", async (t) => {
  const cfg = setup(t, {});
  const dir = join(cfg.stateDir, "runner", "pattern-runs", "demo");
  writeFileSync(join(dir, "factory01.json"), JSON.stringify({ id: "factory01", status: "running", definition: { name: "factory", roles: [], handoffs: [] }, instances: { pm: ["claude#pm1"] } }));
  writeFileSync(join(dir, "factory02.json"), JSON.stringify({ id: "factory02", status: "done", definition: { name: "factory", roles: [], handoffs: [] }, instances: { pm: ["claude#pm2"] } }));
  writeFileSync(join(dir, "feature01.json"), JSON.stringify({ id: "feature01", status: "running", definition: { name: "feature", roles: [], handoffs: [] }, instances: { pm: ["claude#pm3"] } }));
  const sent = [];
  const notify = async (address, text) => { sent.push([address, text]); };
  assert.deepEqual(await wakeFactoryPm(cfg, [], notify), []);
  assert.deepEqual(await wakeFactoryPm(cfg, ["a", "b"], notify), ["woke: claude#pm1 (run factory01) about a, b"]);
  assert.deepEqual(sent.map(([address]) => address), ["claude#pm1"]);
  assert.match(sent[0][1], /2 task\(s\) back as decided because their runs ended: a, b\./);
});

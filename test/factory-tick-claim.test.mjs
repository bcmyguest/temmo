// The factory tick releases an orphaned task by its owner's live run, not by the run the task still names: a lane's
// claim leaves the old run on the task, and that run ending must not take the task back from its new owner.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { factoryTick } from "../lib/factory-tick.ts";
import { claimTask } from "../lib/tasks.ts";
import { tempDir } from "./helpers/tmp.mjs";

const MIN = 60_000;
const NOW = Date.now();
const LANE = "claude#aaaaaaaaaaaaaaaa";
const GONE = "claude#bbbbbbbbbbbbbbbb";

function setup(t, runs) {
  const home = tempDir(t, "temmo-factory-claim-");
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"), XDG_STATE_HOME: join(home, "xstate"), TEMMO_STATE_DIR: join(home, "state") };
  mkdirSync(join(env.XDG_CONFIG_HOME, "temmo"), { recursive: true });
  writeFileSync(join(env.XDG_CONFIG_HOME, "temmo", "defaults.json"), JSON.stringify({ factory: true }));
  const root = join(home, "repo");
  mkdirSync(root);
  writeFileSync(join(root, "MISSION.md"), "# Mission\n");
  const dir = join(env.TEMMO_STATE_DIR, "runner", "pattern-runs", "demo");
  mkdirSync(dir, { recursive: true });
  for (const run of runs) writeFileSync(join(dir, `${run.id}.json`), JSON.stringify({ definition: { name: run.name ?? "feature", roles: [], handoffs: [] }, pattern: run.name ?? "feature", startedAt: 1, ...run }));
  const cfg = { project: "demo", peer: "operator", stateDir: env.TEMMO_STATE_DIR, peers: [] };
  const policy = readFileSync(new URL("../.temmo/factory/merge-policy.json", import.meta.url), "utf8");
  const run = async (file, argv) => ({ status: 0, stdout: file === "git" && argv[0] === "show" ? policy : file === "gh" && argv[1] === "list" ? "[]" : "", stderr: "" });
  const runner = { startPattern: async () => ({ status: 201, body: { id: "fac0001", status: "running" } }), sessions: async () => ({ status: 200, body: { sessions: [] } }), get: async () => ({ status: 404 }), close: async () => ({ status: 404 }) };
  return { cfg, root, env, run, runner };
}

// The task store the tick reads and writes: list() and update() over one doc, as the file backend's are.
function store(doc) {
  const updates = [];
  return {
    updates,
    list: () => structuredClone(doc.tasks),
    update: async (id, patch) => {
      updates.push([id, patch]);
      const task = doc.tasks.find((item) => item.id === id);
      if (patch.status) task.status = patch.status;
      if ("owner" in patch) { if (patch.owner) task.owner = patch.owner; else delete task.owner; }
      if (patch.progress) task.progress.push({ at: NOW, ...patch.progress });
      return task;
    },
  };
}

const task = (id, extra) => ({ id, title: `Task ${id}`, status: "open", blockers: [], created: 0, updated: 0, progress: [{ at: NOW, by: "pm", text: "working" }], ...extra });

test("a task claimed under a run that already ended stays building under its new owner after one tick", async (t) => {
  const ctx = setup(t, [
    { id: "rundone1", status: "done" },
    { id: "feat01", status: "running", instances: { engineer: [LANE] } },
  ]);
  const doc = { tasks: [task("ready", { run: "rundone1", owner: GONE, status: "blocked" })] };
  claimTask(doc, "ready", LANE, NOW);
  assert.equal(doc.tasks[0].status, "building");
  const tasks = store(doc);
  await factoryTick({ cfg: ctx.cfg, root: ctx.root, runner: ctx.runner, env: ctx.env, run: ctx.run, tasks });
  assert.deepEqual(tasks.updates.filter(([id]) => id === "ready"), [], "the tick writes nothing to the claimed task");
  assert.equal(doc.tasks[0].status, "building");
  assert.equal(doc.tasks[0].owner, LANE);
});

test("a task whose owner's run ended is still released by the tick", async (t) => {
  const ctx = setup(t, [
    { id: "rundone1", status: "done" },
    { id: "feat01", status: "running", instances: { engineer: [LANE] } },
  ]);
  const doc = { tasks: [task("gone", { run: "rundone1", owner: GONE, status: "building" })] };
  const tasks = store(doc);
  const lines = await factoryTick({ cfg: ctx.cfg, root: ctx.root, runner: ctx.runner, env: ctx.env, run: ctx.run, tasks });
  assert.ok(lines.includes("released: gone (run rundone1 done, was building)"), lines.join("\n"));
  assert.equal(doc.tasks[0].status, "decided");
});

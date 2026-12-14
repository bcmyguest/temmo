// A running factory run takes the current factory template on the next tick: an additive or prompt-only change is
// swapped in and live briefs are re-sent once; a change that drops a role the run holds is refused and the PM told once.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { factoryTick, FACTORY_TASK, refreshFactoryDefinitions } from "../lib/factory-tick.ts";
import { lanesFor } from "../lib/concurrency.ts";
import { getPattern } from "../lib/catalog/patterns.ts";
import { definitionOf, TEMPLATE_LINE } from "../lib/pattern-runs.ts";
import { tempDir } from "./helpers/tmp.mjs";

const ID = "mxkqppu2448cb1";
const PM = "claude#5c2b6a2dc6a9b3c9";
const LANES = ["claude#4a9c6bb78fa38a97", "claude#aa7c7d4423d20af6", "claude#f0d55de887fad999"];
const MISSION = "MISSION.md";
const POLICY = readFileSync(new URL("../.temmo/factory/merge-policy.json", import.meta.url), "utf8");
const noPrs = async (file, argv) => ({ status: 0, stdout: file === "git" && argv[0] === "show" ? POLICY : file === "gh" && argv[1] === "list" ? "[]" : "", stderr: "" });
const tasks = { list: () => [], update: async () => ({}) };

function setup(t, shape) {
  const home = tempDir(t, "temmo-factory-refresh-");
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"), XDG_STATE_HOME: join(home, "xstate"), TEMMO_STATE_DIR: join(home, "state") };
  mkdirSync(join(env.XDG_CONFIG_HOME, "temmo"), { recursive: true });
  writeFileSync(join(env.XDG_CONFIG_HOME, "temmo", "defaults.json"), JSON.stringify({ factory: true }));
  const root = join(home, "repo");
  mkdirSync(root);
  writeFileSync(join(root, MISSION), "# Mission\n");
  const cfg = { project: "demo", peer: "operator", stateDir: env.TEMMO_STATE_DIR, peers: [] };
  const current = definitionOf(lanesFor(getPattern(cfg, "factory", env), env));
  const old = shape(structuredClone(current));
  const dir = join(env.TEMMO_STATE_DIR, "runner", "pattern-runs", "demo");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${ID}.json`);
  const run = {
    id: ID, openshell: true, runner: true, pattern: "factory", status: "running", task: `${FACTORY_TASK} Mission file: ${MISSION}.`,
    active: "pm", live: [{ role: "pm", index: 0 }, { role: "lane", index: 1 }], definition: old,
    sessions: { pm: PM, lane: LANES[0], feature: "run:mxky8jb85ec3ac" },
    instances: { pm: [PM], lane: LANES, feature: ["run:mxky8jb85ec3ac", "run:mxlnht5i37b125", "run:mxky8k7u0dc148"] },
    arrivals: { pm: [{ from: "lane", on: "built", index: 0 }] }, visits: { pm: [80], lane: [54, 51, 51], feature: [6, 3, 2] },
    handoffs: [{ seq: 1, at: 1, from: "pm", to: "lane", on: "assign", note: "build task 7", instance: "0,1,2" }], notes: [], startedAt: Date.now(),
  };
  writeFileSync(file, JSON.stringify(run));
  const sent = [];
  const runner = {
    send: async (address, text) => { sent.push({ address, text }); return { status: 200, body: { status: "queued" } }; },
    startPattern: async () => { throw new Error("the running factory run must keep the tick from starting another"); },
    get: async () => ({ status: 404 }), close: async () => ({ status: 404 }),
  };
  const read = () => JSON.parse(readFileSync(file, "utf8"));
  return { env, cfg, root, runner, sent, read, run, current };
}

/** An older template: pm and lane had other prompts and the docs call role did not exist yet. */
const older = (definition) => {
  definition.roles = definition.roles.filter((role) => role.id !== "docs").map((role) => (role.id === "pm" || role.id === "lane" ? { ...role, responsibility: `old ${role.id} prompt` } : role));
  definition.handoffs = definition.handoffs.filter((handoff) => handoff.from !== "docs" && handoff.to !== "docs");
  return definition;
};

test("a running factory run takes the current template on tick, keeps its state, and rebriefs live changed roles once", async (t) => {
  const { env, cfg, root, runner, sent, read, run, current } = setup(t, older);
  const tick = () => factoryTick({ cfg, root, runner, env, run: noPrs, tasks });
  const lines = await tick();
  const after = read();
  assert.deepEqual(after.definition, current);
  for (const key of ["sessions", "instances", "arrivals", "live", "visits", "handoffs", "active", "status", "task"]) assert.deepEqual(after[key], run[key], key);
  assert.ok(lines.includes(`journal: run ${ID}: took the current factory template; changed briefs: pm, lane`), lines.join("\n"));
  // Only the live instances whose brief changed: pm and lane instance 2, not the idle lanes.
  assert.deepEqual(sent.map((item) => item.address), [PM, LANES[1]]);
  const pm = current.roles.find((role) => role.id === "pm");
  assert.ok(sent[0].text.includes(TEMPLATE_LINE));
  assert.ok(sent[0].text.includes(pm.responsibility));
  // The PM's event list now names the docs call role the old template lacked.
  assert.match(sent[0].text, /" -> docs/);
  assert.match(sent[1].text, /Instance 2 of 3\./);

  const again = await tick();
  assert.equal(sent.length, 2, "a second tick rebriefs nobody");
  assert.ok(!again.some((line) => line.includes("factory template")), again.join("\n"));
});

test("a template that drops a role the run holds is refused, and the PM is told once", async (t) => {
  const { env, cfg, runner, sent, read, run } = setup(t, (definition) => {
    definition.roles.push({ id: "legacy", harness: "claude", responsibility: "A role the template no longer has." });
    definition.handoffs.push({ from: "pm", to: "legacy", on: "legacy-work" }, { from: "legacy", to: "pm", on: "legacy-done" });
    return definition;
  });
  const before = read();
  before.instances.legacy = ["claude#1111111111111111"];
  before.visits.legacy = [1];
  writeFileSync(join(env.TEMMO_STATE_DIR, "runner", "pattern-runs", "demo", `${ID}.json`), JSON.stringify(before));
  const told = [];
  const notify = async (address, text) => { told.push({ address, text }); };
  const first = await refreshFactoryDefinitions(cfg, runner, env, notify);
  assert.deepEqual(first, [`run ${ID}: kept its definition, the new factory template role legacy is gone; told ${PM}`]);
  assert.equal(told.length, 1);
  assert.equal(told[0].address, PM);
  assert.match(told[0].text, /keeps its old definition because role legacy is gone/);
  assert.deepEqual(read().definition, before.definition);
  assert.deepEqual(read().instances, before.instances);
  assert.deepEqual(await refreshFactoryDefinitions(cfg, runner, env, notify), []);
  assert.equal(told.length, 1, "the PM hears about one refused template once");
  assert.equal(sent.length, 0);
  assert.equal(run.status, read().status);
});

test("a template that shrinks a role below the instances the run holds is refused", async (t) => {
  const { env, cfg, runner, read } = setup(t, (definition) => definition);
  writeFileSync(join(env.XDG_CONFIG_HOME, "temmo", "defaults.json"), JSON.stringify({ factory: true, concurrency: { lanes: 2 } }));
  const told = [];
  const lines = await refreshFactoryDefinitions(cfg, runner, env, async (address, text) => { told.push({ address, text }); });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /role lane drops to 2 of the 3 instances the run holds/);
  assert.equal(read().definition.roles.find((role) => role.id === "lane").count, 3);
  assert.equal(told.length, 1);
});

test("an unchanged template writes nothing and journals nothing", async (t) => {
  const { env, cfg, runner, sent, read } = setup(t, (definition) => definition);
  const before = readFileSync(join(env.TEMMO_STATE_DIR, "runner", "pattern-runs", "demo", `${ID}.json`), "utf8");
  assert.deepEqual(await refreshFactoryDefinitions(cfg, runner, env, async () => { throw new Error("nobody is told"); }), []);
  assert.equal(JSON.stringify(read()), JSON.stringify(JSON.parse(before)));
  assert.equal(sent.length, 0);
});

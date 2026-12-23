// The four factory states: how old markers read, what the tick does in each, the daily ceiling, and that a running run
// finishes while Draining but calls no new work.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { factoryState, factorySwitch, setFactoryOn, setFactoryState } from "../lib/factory-switch.ts";
import { factoryProjects } from "../lib/factory-ticks.ts";
import { factoryTick } from "../lib/factory-tick.ts";
import { factoryStatus } from "../lib/factory-status.ts";
import { writeFactoryPlan } from "../lib/factory-plan.ts";
import { applyPatternAdvance, launchPatternRun, runStatus } from "../lib/pattern-runs.ts";
import { seedPatternRun } from "../lib/pattern-workflow.ts";
import { isProjectPaused, setProjectPaused } from "../lib/project-pause.ts";
import { startSession } from "../lib/sessions/launch.ts";
import { tempDir } from "./helpers/tmp.mjs";

const POLICY = readFileSync(new URL("../.temmo/factory/merge-policy.json", import.meta.url), "utf8");
const DAY = 86_400_000;
const EVERY = [0, 1, 2, 3, 4, 5, 6];

function setup(t, defaults = {}) {
  const home = tempDir(t, "temmo-factory-state-");
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"), XDG_STATE_HOME: join(home, "xstate"), TEMMO_STATE_DIR: join(home, "state") };
  mkdirSync(join(env.XDG_CONFIG_HOME, "temmo"), { recursive: true });
  writeFileSync(join(env.XDG_CONFIG_HOME, "temmo", "defaults.json"), JSON.stringify(defaults));
  const root = join(home, "repo");
  mkdirSync(root);
  writeFileSync(join(root, "MISSION.md"), "# Mission\n");
  const runs = join(env.TEMMO_STATE_DIR, "runner", "pattern-runs", "demo");
  mkdirSync(runs, { recursive: true });
  const cfg = { project: "demo", peer: "operator", stateDir: env.TEMMO_STATE_DIR, peers: [] };
  const started = [];
  const swept = [];
  const addRun = (id, run) => writeFileSync(join(runs, `${id}.json`), JSON.stringify({ id, pattern: "factory", task: "t", status: "done", active: "pm", startedAt: Date.now(), definition: { roles: [{ id: "pm" }], handoffs: [] }, sessions: {}, instances: {}, live: [], ...run }));
  const runner = { startPattern: async (input) => { started.push(input); return { status: 201, body: { id: "fac0001", status: "running" } }; }, get: async () => ({ status: 404 }), close: async () => ({ status: 404 }) };
  const run = async (file, argv) => {
    if (file === "gh" && argv[1] === "list") swept.push(argv);
    return { status: 0, stdout: file === "git" && argv[0] === "show" ? POLICY : file === "gh" && argv[1] === "list" ? "[]" : "", stderr: "" };
  };
  const tick = () => factoryTick({ cfg, root, runner, env, run, tasks: { list: () => [], update: async () => ({}) } });
  return { cfg, env, started, swept, addRun, tick, state: (now) => factoryState(cfg, env, now) };
}

/** A daily window that is open, or shut, for hours around now. */
const windowAround = (open) => {
  const clock = (hours) => new Date(Date.now() + hours * 3_600_000).toISOString().slice(11, 16);
  return { days: EVERY, start: clock(open ? -2 : 2), end: clock(open ? 2 : 4) };
};

const state0 = (cfg, env) => { const { state, ticks, held } = factoryState(cfg, env); return [state, ticks, held]; };

test("old markers keep their meaning", (t) => {
  const byDefault = setup(t, { factory: true });
  assert.equal(byDefault.state().state, "running");
  assert.equal(setup(t).state().state, "off");
  setProjectPaused(byDefault.cfg, true);
  assert.deepEqual(byDefault.state(), { state: "draining", ticks: true, starts: false, held: true });
  setFactoryOn(byDefault.cfg, true);
  assert.equal(byDefault.state().state, "draining", "a pause over an on switch drains");
});

test("a project both off and paused reads as Off with new sessions still held, so an update starts no merge sweep", async (t) => {
  for (const mark of [(cfg) => setFactoryOn(cfg, false), () => {}]) {
    const { cfg, state, tick, swept, started } = setup(t);
    mark(cfg);
    setProjectPaused(cfg, true);
    assert.deepEqual(state(), { state: "off", ticks: false, starts: false, held: true });
    assert.match((await tick())[0], /^skipped: factory is off/);
    assert.deepEqual([swept.length, started.length], [0, 0]);
    assert.equal(isProjectPaused(cfg), true, "sessions stay blocked");
    setFactoryState(cfg, "off");
    assert.equal(state().held, false, "choosing Off again clears the old pause");
  }
});

test("each state writes markers an older version still reads", (t) => {
  const { cfg, state } = setup(t);
  const marker = () => readFileSync(join(cfg.stateDir, "demo", "factory"), "utf8").trim();
  setFactoryState(cfg, "running");
  assert.deepEqual([state().state, marker(), isProjectPaused(cfg)], ["running", "on", false]);
  setFactoryState(cfg, "draining");
  assert.deepEqual([state().state, marker(), isProjectPaused(cfg)], ["draining", "on", true]);
  setFactoryState(cfg, "off");
  assert.deepEqual([state().state, marker(), isProjectPaused(cfg)], ["off", "off", false]);
  assert.throws(() => setFactoryState(cfg, "scheduled"), /window/);
  assert.equal(state().state, "off", "a refused change leaves the state");
});

test("Draining is refused where the tick is off, so holding new sessions starts no merge sweep", async (t) => {
  const { cfg, env, tick, swept } = setup(t);
  assert.throws(() => setFactoryState(cfg, "draining", env), /not running/);
  assert.deepEqual(state0(cfg, env), ["off", false, false]);
  writeFactoryPlan(cfg, { timeZone: "UTC", window: windowAround(false), runsPerDay: null });
  setFactoryState(cfg, "scheduled");
  assert.throws(() => setFactoryState(cfg, "draining", env), /not running/);
  setProjectPaused(cfg, true);
  assert.deepEqual(state0(cfg, env), ["scheduled", false, true], "a hold outside the window opens nothing");
  assert.match((await tick())[0], /^skipped: factory is scheduled, outside its window/);
  writeFactoryPlan(cfg, { timeZone: "UTC", window: windowAround(true), runsPerDay: null });
  assert.deepEqual(state0(cfg, env), ["draining", true, true], "inside it the hold drains");
  assert.equal(swept.length, 0);
});

test("draining a project that runs through defaults.json writes no switch", (t) => {
  const { cfg, env, state } = setup(t, { factory: true });
  setFactoryState(cfg, "draining", env);
  assert.equal(state().state, "draining");
  assert.equal(factorySwitch(cfg), undefined);
});

test("Draining sweeps and reconciles, and starts no run", async (t) => {
  const { cfg, tick, swept, started } = setup(t);
  setFactoryState(cfg, "running");
  setFactoryState(cfg, "draining");
  assert.deepEqual(await tick(), ["skipped: project is paused"]);
  assert.ok(swept.length > 0, "the merge sweep read the open PRs");
  assert.equal(started.length, 0);
});

test("Scheduled is Running inside its window and Off outside, and the built-in schedule ticks it", async (t) => {
  const inside = setup(t);
  writeFactoryPlan(inside.cfg, { timeZone: "UTC", window: windowAround(true), runsPerDay: null });
  setFactoryState(inside.cfg, "scheduled");
  assert.deepEqual(await inside.tick(), ["started: run fac0001"]);
  assert.deepEqual(factoryProjects([{ ...inside.cfg, root: "/r/demo" }], []).map((p) => p.project), ["demo"]);

  const outside = setup(t);
  writeFactoryPlan(outside.cfg, { timeZone: "UTC", window: windowAround(false), runsPerDay: null });
  setFactoryState(outside.cfg, "scheduled");
  assert.match((await outside.tick())[0], /^skipped: factory is scheduled, outside its window until /);
  assert.deepEqual([outside.swept.length, outside.started.length], [0, 0]);
});

test("Scheduled with an unreadable plan starts nothing and says why", async (t) => {
  const { cfg, state, tick, started } = setup(t);
  writeFactoryPlan(cfg, { timeZone: "UTC", window: windowAround(true), runsPerDay: null });
  setFactoryState(cfg, "scheduled");
  writeFileSync(join(cfg.stateDir, "demo", "factory-plan.json"), "{");
  assert.equal(state().starts, false);
  assert.match(state().problem, /factory-plan\.json/);
  await tick();
  assert.equal(started.length, 0);
});

test("the daily ceiling counts today's factory runs from the run files; with none set, runs start as before", async (t) => {
  const { cfg, env, tick, started, addRun } = setup(t, { factory: true });
  addRun("fac00001", {});
  addRun("fac00002", { status: "failed" });
  addRun("fac00003", { startedAt: Date.now() - 2 * DAY });
  addRun("fac00004", { pattern: "feature" });
  addRun("fac00005", { parent: { run: "fac00001", role: "lane", index: 0 } });
  assert.deepEqual(factoryStatus(cfg, { env }).today.ceiling, null);
  assert.equal(factoryStatus(cfg, { env }).today.runs, 2);
  writeFactoryPlan(cfg, { timeZone: "UTC", window: null, runsPerDay: 2 });
  assert.match((await tick()).at(-1), /^skipped: 2 factory runs started today, the daily ceiling is 2; next start after /);
  assert.equal(started.length, 0);
  writeFactoryPlan(cfg, { timeZone: "UTC", window: null, runsPerDay: 3 });
  assert.deepEqual(await tick(), ["started: run fac0001"]);
});

test("while Draining a running run starts its own next role, a factory calls no child, and a new session is refused", async (t) => {
  const { cfg, env } = setup(t);
  const starts = [];
  const start = async (_cfg, options) => { starts.push(options.call ?? options.patternRole); return { status: "started", session: `claude#${String(starts.length).padStart(16, "0")}` }; };
  const factory = {
    name: "factory",
    roles: [{ id: "pm", harness: "claude", model: "claude-opus-5-5", responsibility: "Groom." }, { id: "feature", pattern: "feature", responsibility: "Build." }],
    handoffs: [{ from: "pm", to: "feature", on: "ready" }, { from: "feature", to: "pm", on: "done" }],
  };
  setFactoryState(cfg, "running");
  await launchPatternRun(cfg, seedPatternRun({ name: "factory", task: "Run", definition: factory }, "facdrain", () => 1), env, start);
  setFactoryState(cfg, "draining");
  const advanced = await applyPatternAdvance(cfg, "facdrain", "ready", { start, env, override: true });
  assert.equal(starts.length, 1);
  assert.match(advanced.detail, /factory draining: feature not started/);
  assert.equal(runStatus(cfg, "facdrain").outcome, "factory draining");

  assert.deepEqual(await startSession(cfg, { harness: "claude", prompt: "hi", env }), { status: "failed", detail: "New work is paused for this project" });
  await assert.rejects(startSession(cfg, { harness: "claude", prompt: "hi", env, patternRole: "reviewer" }), /not registered/, "a run's own role passes the pause, and stops at the next check");
});

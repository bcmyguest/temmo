// A factory run whose project switch is off starts no new child run (antimemetics, blitz, release, feature); its outcome says so.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setFactoryOn } from "../lib/factory-switch.ts";
import { applyPatternAdvance, launchPatternRun, runStatus } from "../lib/pattern-runs.ts";
import { seedPatternRun } from "../lib/pattern-workflow.ts";
import { tempDir } from "./helpers/tmp.mjs";

const factory = {
  name: "factory",
  roles: [
    { id: "pm", harness: "claude", model: "claude-opus-5-5", responsibility: "Groom the backlog." },
    { id: "antimemetics", pattern: "antimemetics", responsibility: "Remove code nothing needs." },
  ],
  handoffs: [
    { from: "pm", to: "antimemetics", on: "cleanup due" },
    { from: "antimemetics", to: "pm", on: "done" },
  ],
};

function setup(t) {
  const stateDir = tempDir(t, "temmo-factory-off-");
  mkdirSync(join(stateDir, "runner", "pattern-runs", "demo"), { recursive: true });
  const cfg = { project: "demo", peer: "operator", stateDir, peers: [] };
  const starts = [];
  let next = 0;
  const start = async (_cfg, options) => {
    starts.push(options.call ?? options.patternRole);
    return { status: "started", session: `claude#${String(++next).padStart(16, "0")}` };
  };
  return { cfg, starts, start };
}

test("a factory run with its switch on starts the antimemetics child on cleanup due", async (t) => {
  const { cfg, starts, start } = setup(t);
  setFactoryOn(cfg, true);
  const id = "fac42on";
  const env = {};
  await launchPatternRun(cfg, seedPatternRun({ name: factory.name, task: "Run the factory", definition: factory }, id, () => 1), env, start);
  const advanced = await applyPatternAdvance(cfg, id, "cleanup due", { start, env, override: true });
  assert.equal(advanced.status, "running");
  assert.equal(starts.at(-1), "antimemetics");
});

test("with the factory switch off, cleanup due starts no antimemetics run", async (t) => {
  const { cfg, starts, start } = setup(t);
  setFactoryOn(cfg, false);
  const id = "fac42off";
  const env = {};
  await launchPatternRun(cfg, seedPatternRun({ name: factory.name, task: "Run the factory", definition: factory }, id, () => 1), env, start);
  const before = starts.length;
  const advanced = await applyPatternAdvance(cfg, id, "cleanup due", { start, env, override: true });
  assert.equal(starts.length, before, "no child run was started");
  assert.match(advanced.detail, /factory off: antimemetics not started/);
  const run = runStatus(cfg, id);
  assert.equal(run.outcome, "factory off");
  assert.ok(run.notes.some((note) => /factory off/.test(note)), "the run records the factory-off skip");
  assert.equal(run.status, "done");
});

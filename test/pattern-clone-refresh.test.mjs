// A handoff brings origin/main into the run's sandbox clone before it wakes the next role (runner refreshRunClones).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { test } from "node:test";
import { getPattern, saveTeamText } from "../lib/catalog/patterns.ts";
import { ORIGIN_NOTE } from "../lib/pattern-runs.ts";
import { createFakeAdapter } from "../runner/adapters/fake.ts";
import { startFakeNtfy } from "./helpers/fake-ntfy.mjs";
import { makeRunner, setup, until } from "./helpers/runner-ctx.mjs";
import { scaled } from "./helpers/time.mjs";

const TEAM = 'digraph relay { pm [agent=claude, prompt="Plan"]; lane [agent=claude, prompt="Build"]; pm -> lane [on="ready"]; lane -> done [on="built"]; }';

async function fixture(t, adapter) {
  const fake = await startFakeNtfy();
  const ctx = setup(fake);
  const git = (...args) => execFileSync("git", ["-C", ctx.root, "-c", "user.name=Tests", "-c", "user.email=tests@example.test", ...args], { env: ctx.env, stdio: "ignore" });
  git("init", "--quiet", "--template=", "-b", "main");
  git("commit", "--quiet", "--allow-empty", "-m", "initial");
  await saveTeamText(ctx.cfg, "relay", TEAM, ctx.env, {});
  const { runner } = makeRunner(ctx, [adapter]);
  t.after(async () => {
    await runner.stop();
    await fake.close();
    rmSync(ctx.home, { recursive: true, force: true });
  });
  await runner.boot();
  return runner;
}

test("a handoff fetches origin/main into the run's clone once, before the next role's input", { timeout: scaled(10_000) }, async (t) => {
  const adapter = createFakeAdapter({ harness: "claude", capabilities: { places: ["openshell"] }, fetchOrigin: true });
  const runner = await fixture(t, adapter);
  const started = await runner.startPattern({ project: "demo", name: "relay", task: "Ship it" });
  await until(() => adapter.calls.some((call) => call.op === "send"), "the pm's brief");
  const advanced = await runner.advancePattern({ project: "demo", id: started.id, event: "ready", override: true });
  assert.equal(advanced.status, "running");
  await until(() => adapter.calls.filter((call) => call.op === "send").length >= 2, "the lane's brief");
  const ops = adapter.calls.map((call) => call.op);
  const fetches = adapter.calls.filter((call) => call.op === "fetchOrigin");
  assert.equal(fetches.length, 1, "the pm and lane share one clone, fetched once");
  assert.equal(fetches[0].ref, "main");
  assert.ok(ops.indexOf("fetchOrigin") < ops.lastIndexOf("send"), "the fetch lands before the lane's brief");
  assert.ok(adapter.calls.filter((call) => call.op === "send").every((call) => call.text.includes(ORIGIN_NOTE)), "each brief says where merged work is");
});

test("a session with no sandbox clone hands off without a fetch", { timeout: scaled(10_000) }, async (t) => {
  const adapter = createFakeAdapter({ harness: "claude", capabilities: { places: ["openshell"] } });
  const runner = await fixture(t, adapter);
  const started = await runner.startPattern({ project: "demo", name: "relay", task: "Ship it" });
  await until(() => adapter.calls.some((call) => call.op === "send"), "the pm's brief");
  const advanced = await runner.advancePattern({ project: "demo", id: started.id, event: "ready", override: true });
  assert.equal(advanced.status, "running");
  assert.ok(!adapter.calls.some((call) => call.op === "fetchOrigin"));
});

test("factory briefs never park work on the operator, and its child runs file their own tasks", async (t) => {
  const fake = await startFakeNtfy();
  const ctx = setup(fake);
  t.after(async () => { await fake.close(); rmSync(ctx.home, { recursive: true, force: true }); });
  const prompt = (name, role) => getPattern(ctx.cfg, name, ctx.env).roles.find((item) => item.id === role).responsibility;
  assert.match(prompt("factory", "pm"), /an operator wait is a stall you resolve/);
  assert.match(prompt("scout", "scout"), /File at most 5 open tasks \(create=true\) titled 'scout: <gap>'/);
  assert.match(prompt("docs", "auditor"), /open task \(create=true\) titled 'docs: <gap>'/);
  assert.match(prompt("ux", "walker"), /task_update create=true[\s\S]*new tasks titled 'ux: <friction>'/);
});

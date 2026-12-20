// `temmo land sweep` is the merge half of the factory's sweep, reachable with the factory switch off. Before it, the
// only caller of mergeSweep was factoryTick, which returns early when the factory is off, so an approved green PR had
// no path to main at all: `land request` and `land finish` both stop at "open a PR" (measured 2026-12-20, the operator
// asked for "a way to land things at the very least" with the factory off).
//
// The sweep must not hand a PR back to a lane: factoryOn is deliberately not passed, because no lane is running.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";

const CLI = readFileSync(new URL("../lib/land-cli.ts", import.meta.url), "utf8");
const SWEEP = readFileSync(new URL("../lib/land-sweep.ts", import.meta.url), "utf8");

test("land sweep exists and is documented in the usage text", () => {
  assert.match(CLI, /if \(action === "sweep"\)/, "land-cli dispatches a sweep action");
  assert.match(CLI, /Usage: temmo land sweep/, "the usage text names it");
  assert.match(CLI, /landSweep\(\{ out, err, run, cwd, env, cfg \}\)/, "it delegates to the sweep module");
});

test("the sweep never passes factoryOn, so it cannot hand a PR to a lane that is not running", () => {
  assert.match(SWEEP, /mergeSweep\(\{/, "the sweep calls mergeSweep");
  assert.doesNotMatch(SWEEP, /factoryOn/, "no factoryOn: a hand-back needs a running lane");
});

test("the sweep reports every action, and says so when there is nothing to merge", () => {
  assert.match(SWEEP, /nothing to merge/, "an empty sweep says so instead of printing nothing");
  assert.match(SWEEP, /for \(const item of actions\) out\.write/, "every action reaches the operator");
});

import test from "node:test";
import assert from "node:assert/strict";
import { scoreAttempt, costPerMerge, summarizeArm } from "../lib/factory-bench/score.ts";

const DEFAULT_USAGE = { prefix: 10, accumulated: 5, cacheRead: 10, output: 3 };
const rec = (run, usd, usage = DEFAULT_USAGE, node = "t") => ({
  ts: 1, harness: "claude", model: "m", role: "main", run, node, pr: null, usage, usd,
});

test("scoreAttempt sums the run's priced turns and leaves other runs out", () => {
  const records = [rec("r1", 0.5), rec("r1", 0.25), rec("r2", 9), rec("r1", null, null)];
  const a = scoreAttempt({ task: "t", arm: "base", rep: 0, run: "r1", merged: true, reviewRounds: 2, escalations: 1 }, records);
  assert.equal(a.usd, 0.75);
  assert.equal(a.turns, 3);
  assert.equal(a.unpriced, 0);
  assert.equal(a.merged, true);
  assert.equal(a.reviewRounds, 2);
  assert.equal(a.escalations, 1);
});

test("scoreAttempt counts a turn with no usage as unpriced, not zero", () => {
  const records = [rec("r1", 0.5), rec("r1", null, null)];
  const a = scoreAttempt({ task: "t", arm: "base", rep: 0, run: "r1", merged: false, reviewRounds: 0, escalations: 0 }, records);
  assert.equal(a.usd, 0.5);
  assert.equal(a.withUsage, 1);
  assert.equal(a.turns, 2);
});

test("costPerMerge divides total cost by merged attempts, null when none merged", () => {
  const attempts = [
    { usd: 1, merged: true },
    { usd: 2, merged: true },
    { usd: 3, merged: false },
  ];
  assert.equal(costPerMerge(attempts), 3);
  assert.equal(costPerMerge([{ usd: 1, merged: false }]), null);
});

test("summarizeArm gives merge rate, mean review rounds and escalations", () => {
  const s = summarizeArm([
    { merged: true, reviewRounds: 1, escalations: 0, usd: 1 },
    { merged: false, reviewRounds: 3, escalations: 2, usd: 2 },
  ]);
  assert.deepEqual(s, { attempts: 2, merged: 1, mergeRate: 0.5, meanReviewRounds: 2, escalations: 2, usd: 3, costPerMerge: 3 });
});

test("scoreAttempt counts only the attempt's own task when two tasks share a run", () => {
  const records = [rec("r1", 0.5, DEFAULT_USAGE, "alpha"), rec("r1", 0.25, DEFAULT_USAGE, "beta"), rec("r1", 0.125, DEFAULT_USAGE, "alpha")];
  const a = scoreAttempt({ task: "alpha", arm: "base", rep: 0, run: "r1", merged: true, reviewRounds: 1, escalations: 0 }, records);
  const b = scoreAttempt({ task: "beta", arm: "base", rep: 0, run: "r1", merged: true, reviewRounds: 1, escalations: 0 }, records);
  assert.equal(a.usd, 0.625);
  assert.equal(a.turns, 2);
  assert.equal(b.usd, 0.25);
  assert.equal(b.turns, 1);
});

test("an attempt with an unpriced turn has no known cost", () => {
  const records = [rec("r1", 0.5, "t"), { ...rec("r1", null, "t") }];
  const a = scoreAttempt({ task: "t", arm: "base", rep: 0, run: "r1", merged: true, reviewRounds: 1, escalations: 0 }, records);
  assert.equal(a.unpriced, 1);
  assert.equal(a.usd, null);
});

test("an unpriced attempt makes the cost per merge and the arm total unknown, not zero", () => {
  assert.equal(costPerMerge([{ usd: 1, merged: true }, { usd: null, merged: true }]), null);
  const s = summarizeArm([{ merged: true, reviewRounds: 1, escalations: 0, usd: 1 }, { merged: false, reviewRounds: 1, escalations: 0, usd: null }]);
  assert.equal(s.usd, null);
  assert.equal(s.costPerMerge, null);
});

import test from "node:test";
import assert from "node:assert/strict";
import { signFlipP, bootstrapCI, holm, pairedGap, isSimilar } from "../lib/factory-bench/stats.ts";

test("sign-flip: four equal positive differences have two-sided p = 2/16", () => {
  assert.equal(signFlipP([1, 1, 1, 1]), 0.125);
});

test("sign-flip: a symmetric pair has no evidence against zero", () => {
  assert.equal(signFlipP([1, -1]), 1);
});

test("sign-flip: a large sample uses seeded Monte Carlo and is reproducible", () => {
  const diffs = Array.from({ length: 30 }, (_, i) => (i % 3 === 0 ? -1 : 2));
  const a = signFlipP(diffs, { seed: 7, samples: 5000 });
  assert.equal(a, signFlipP(diffs, { seed: 7, samples: 5000 }));
  assert.ok(a > 0 && a < 0.05, `expected a small p-value, got ${a}`);
});

test("bootstrap: identical differences give a degenerate interval at that value", () => {
  const ci = bootstrapCI([5, 5, 5], { seed: 3 });
  assert.deepEqual([ci.lo, ci.hi, ci.mean], [5, 5, 5]);
});

test("bootstrap: the interval brackets the mean and stays within the data", () => {
  const ci = bootstrapCI([1, 2, 3, 4, 5], { seed: 3, iterations: 2000 });
  assert.equal(ci.mean, 3);
  assert.ok(ci.lo <= 3 && ci.hi >= 3, JSON.stringify(ci));
  assert.ok(ci.lo >= 1 && ci.hi <= 5, JSON.stringify(ci));
});

test("holm: step-down adjustment on a known family", () => {
  assert.deepEqual(holm([0.01, 0.04, 0.03]), [0.03, 0.06, 0.06]);
});

test("holm: adjusted values never exceed 1", () => {
  assert.deepEqual(holm([0.9, 0.8]), [1, 1]);
});

test("similar: a gap interval within plus or minus 10 points is similar", () => {
  assert.equal(isSimilar({ lo: -3, hi: 9.5 }), true);
  assert.equal(isSimilar({ lo: -10, hi: 10 }), true);
});

test("similar: an interval reaching past 10 points is not similar", () => {
  assert.equal(isSimilar({ lo: -3, hi: 10.5 }), false);
  assert.equal(isSimilar({ lo: -12, hi: -1 }), false);
});

test("pairedGap: no difference is similar and not significant", () => {
  const g = pairedGap([0, 0, 0, 0], { seed: 1 });
  assert.equal(g.mean, 0);
  assert.equal(g.similar, true);
  assert.equal(g.p, 1);
});

test("pairedGap: a consistent 20-point gap is significant and not similar", () => {
  const g = pairedGap([20, 20, 20, 20, 20, 20], { seed: 1 });
  assert.equal(g.mean, 20);
  assert.equal(g.similar, false);
  assert.ok(g.p < 0.05, JSON.stringify(g));
});

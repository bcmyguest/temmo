import { test } from "node:test";
import assert from "node:assert/strict";
import { testConcurrency } from "../lib/test-timeouts.ts";

test("testConcurrency runs at most a quarter of the cores, fewer as the host's load rises, never under 2", () => {
  assert.equal(testConcurrency({ cpus: 32, load: 0 }), 8);
  assert.equal(testConcurrency({ cpus: 32, load: 20 }), 8);
  assert.equal(testConcurrency({ cpus: 32, load: 27 }), 5);
  assert.equal(testConcurrency({ cpus: 32, load: 29.6 }), 2);
  assert.equal(testConcurrency({ cpus: 32, load: 45 }), 2);
  assert.equal(testConcurrency({ cpus: 4, load: 0 }), 2);
  assert.equal(testConcurrency({ cpus: 1, load: 0 }), 1);
});

test("TEMMO_TEST_CONCURRENCY overrides the load-based count; a bad value is ignored", () => {
  assert.equal(testConcurrency({ cpus: 32, load: 0, env: { TEMMO_TEST_CONCURRENCY: "5" } }), 5);
  for (const bad of ["", "0", "-1", "abc", "2.5"]) assert.equal(testConcurrency({ cpus: 32, load: 0, env: { TEMMO_TEST_CONCURRENCY: bad } }), 8, bad);
});

test("waitForCores starts at once on a free host and waits for the load to fall on a busy one, up to its cap", async () => {
  const { waitForCores, startLoad } = await import("../lib/test-timeouts.ts");
  assert.equal(startLoad(32), 24);
  let clock = 0;
  const sleep = async (ms) => { clock += ms; };
  assert.equal(await waitForCores({ cpus: 32, load: () => 10, maxWaitMs: 60_000, pollMs: 1000, now: () => clock, sleep }), 0);
  const loads = [40, 30, 20];
  assert.equal(await waitForCores({ cpus: 32, load: () => loads.shift() ?? 20, maxWaitMs: 60_000, pollMs: 1000, now: () => clock, sleep }), 2000);
  clock = 0;
  assert.equal(await waitForCores({ cpus: 32, load: () => 50, maxWaitMs: 2500, pollMs: 1000, now: () => clock, sleep }), 2500);
});

test("withoutConcurrency drops a caller's --test-concurrency in both forms and keeps the rest", async () => {
  const { withoutConcurrency } = await import("../lib/test-timeouts.ts");
  assert.deepEqual(withoutConcurrency(["--test-concurrency=8", "test/a.test.mjs", "--test-concurrency", "4", "--test-name-pattern", "x"]), ["test/a.test.mjs", "--test-name-pattern", "x"]);
});

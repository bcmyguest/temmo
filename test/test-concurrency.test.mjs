import { test } from "node:test";
import assert from "node:assert/strict";
import { busyCores, testConcurrency } from "../lib/test-timeouts.ts";

test("testConcurrency runs at most half the cores, fewer as the host gets busy, never under 2", () => {
  assert.equal(testConcurrency({ cpus: 32, busy: 0 }), 16);
  assert.equal(testConcurrency({ cpus: 32, busy: 20 }), 12);
  assert.equal(testConcurrency({ cpus: 32, busy: 27 }), 5);
  assert.equal(testConcurrency({ cpus: 32, busy: 29.6 }), 2);
  assert.equal(testConcurrency({ cpus: 32, busy: 45 }), 2);
  assert.equal(testConcurrency({ cpus: 4, busy: 0 }), 2);
  assert.equal(testConcurrency({ cpus: 1, busy: 0 }), 1);
});

test("TEMMO_TEST_CONCURRENCY overrides the count; a bad value is ignored", () => {
  assert.equal(testConcurrency({ cpus: 32, busy: 0, env: { TEMMO_TEST_CONCURRENCY: "5" } }), 5);
  for (const bad of ["", "0", "-1", "abc", "2.5"]) assert.equal(testConcurrency({ cpus: 32, busy: 0, env: { TEMMO_TEST_CONCURRENCY: bad } }), 16, bad);
});

test("waitForCores starts at once on a free host and waits for free cores on a busy one, up to its cap", async () => {
  const { waitForCores, startBusy } = await import("../lib/test-timeouts.ts");
  assert.equal(startBusy(32), 24);
  let clock = 0;
  const sleep = async (ms) => { clock += ms; };
  assert.equal(await waitForCores({ cpus: 32, busy: () => 10, maxWaitMs: 60_000, pollMs: 1000, now: () => clock, sleep }), 0);
  const loads = [40, 30, 20];
  assert.equal(await waitForCores({ cpus: 32, busy: () => loads.shift() ?? 20, maxWaitMs: 60_000, pollMs: 1000, now: () => clock, sleep }), 2000);
  clock = 0;
  assert.equal(await waitForCores({ cpus: 32, busy: () => 50, maxWaitMs: 2500, pollMs: 1000, now: () => clock, sleep }), 2500);
});

test("withoutConcurrency drops a caller's --test-concurrency in both forms and keeps the rest", async () => {
  const { withoutConcurrency } = await import("../lib/test-timeouts.ts");
  assert.deepEqual(withoutConcurrency(["--test-concurrency=8", "test/a.test.mjs", "--test-concurrency", "4", "--test-name-pattern", "x"]), ["test/a.test.mjs", "--test-name-pattern", "x"]);
});

test("busyCores is compute time over elapsed time, so cores waiting on a disk count as free", async () => {
  let clock = 0;
  const cpu = (user) => ({ user, nice: 0, sys: 0, irq: 0 });
  const busy = (rate) => busyCores({ sampleMs: 100, times: () => [cpu(clock * rate), cpu(0)], now: () => clock, sleep: async (ms) => { clock += ms; } });
  assert.equal(await busy(1), 1);
  assert.equal(await busy(0), 0);
});

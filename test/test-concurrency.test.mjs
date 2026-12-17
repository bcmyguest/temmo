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

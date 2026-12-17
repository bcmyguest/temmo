import { test } from "node:test";
import assert from "node:assert/strict";
import { scaleTimeout } from "../lib/test-timeouts.ts";

test("scaleTimeout multiplies by TEMMO_TEST_TIMEOUT_SCALE and leaves the default without it", () => {
  const was = process.env.TEMMO_TEST_TIMEOUT_SCALE;
  try {
    delete process.env.TEMMO_TEST_TIMEOUT_SCALE;
    assert.equal(scaleTimeout(60_000), 60_000);
    process.env.TEMMO_TEST_TIMEOUT_SCALE = "3";
    assert.equal(scaleTimeout(60_000), 180_000);
    assert.equal(scaleTimeout(1500), 4500);
    for (const bad of ["", "0", "-2", "abc", "Infinity"]) {
      process.env.TEMMO_TEST_TIMEOUT_SCALE = bad;
      assert.equal(scaleTimeout(60_000), 60_000, `ignores ${JSON.stringify(bad)}`);
    }
  } finally {
    if (was === undefined) delete process.env.TEMMO_TEST_TIMEOUT_SCALE;
    else process.env.TEMMO_TEST_TIMEOUT_SCALE = was;
  }
});

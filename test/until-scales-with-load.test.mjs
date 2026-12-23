// The shared until helpers stretch their limit by npm test's load factor, and a wait that can never succeed still fails.
import assert from "node:assert/strict";
import { test } from "node:test";
import { until as runnerUntil } from "./helpers/runner-ctx.mjs";
import { until as sandboxUntil } from "./helpers/sandbox-lab.mjs";

function setScale(t, value) {
  const was = process.env.TEMMO_TEST_TIMEOUT_SCALE;
  process.env.TEMMO_TEST_TIMEOUT_SCALE = value;
  t.after(() => { if (was === undefined) delete process.env.TEMMO_TEST_TIMEOUT_SCALE; else process.env.TEMMO_TEST_TIMEOUT_SCALE = was; });
}

for (const [name, until] of [["runner-ctx", runnerUntil], ["sandbox-lab", sandboxUntil]]) {
  test(`${name}: a wait outlasts its written limit under a load factor`, async (t) => {
    setScale(t, "10");
    const start = Date.now();
    assert.equal(await until(() => Date.now() - start > 300 && "arrived", "a late event", 100), "arrived");
  });

  test(`${name}: a wait that can never succeed fails at the scaled limit and names what it waited for`, async (t) => {
    setScale(t, "3");
    const start = Date.now();
    await assert.rejects(until(() => false, "an event that never comes", 100), { message: "timed out waiting for an event that never comes" });
    assert.ok(Date.now() - start >= 300);
  });
}

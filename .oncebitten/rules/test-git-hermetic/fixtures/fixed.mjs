// The child run keeps the test gitconfig: it inherits GIT_CONFIG_GLOBAL and loads the global setup itself.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test("verify-record passes in a child run", () => {
  const env = { ...process.env, TEMMO_PG_PORT: "1" };
  const r = spawnSync(process.execPath, ["--test", "--test-global-setup=test/helpers/global-setup.mjs", "test/verify-record.test.mjs"], { env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

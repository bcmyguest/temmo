// A child test run that drops the hermetic git config: its scratch repos read the operator's ~/.gitconfig.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test("verify-record passes in a child run", () => {
  const env = { ...process.env, TEMMO_PG_PORT: "1" };
  delete env.GIT_CONFIG_GLOBAL;
  const r = spawnSync(process.execPath, ["--test", "test/verify-record.test.mjs"], { env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

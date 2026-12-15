// npm test's global setup hides the operator's ~/.gitconfig from every test: a push option there (GitLab's ci.skip)
// made each scratch repo's `git push` fail, so a recorded verify on the operator's host failed on every PR.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "./helpers/tmp.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

test("the verify-record tests pass under a HOME whose .gitconfig sets a push option", (t) => {
  const home = tempDir(t, "temmo-gitconfig-home-");
  writeFileSync(join(home, ".gitconfig"), "[push]\n\tpushOption = ci.skip\n");
  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), TEMMO_PG_PORT: "1" };
  for (const k of ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "NODE_TEST_CONTEXT"]) delete env[k];
  const probe = spawnSync("git", ["config", "--global", "--get", "push.pushOption"], { env, encoding: "utf8" });
  assert.equal(probe.stdout.trim(), "ci.skip", "the child sees the operator config before global setup runs");
  const r = spawnSync(process.execPath, ["--test", "--test-global-setup=test/helpers/global-setup.mjs", "test/verify-record.test.mjs"],
    { cwd: ROOT, env, encoding: "utf8" });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`.slice(-4000));
  assert.doesNotMatch(r.stdout, /does not support push options/);
});

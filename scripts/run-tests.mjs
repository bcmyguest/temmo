#!/usr/bin/env node
// `npm test`: node --test under the env the recorded verify runs in (verifyEnv): a scratch HOME and XDG config, no
// operator git config, Postgres tests skipped. The scratch HOME is removed when the run ends. Arguments pass to node --test.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyEnv } from "../lib/verify-record.ts";
import { TEST_TIMEOUT_SCALE } from "../lib/test-timeouts.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const home = mkdtempSync(join(tmpdir(), "temmo-test-home-"));
try {
  // The timeout factor and the concurrency bound are set here: verifyEnv drops TEMMO_* variables from the env.
  const env = { ...verifyEnv(home), TEMMO_TEST_TIMEOUT_SCALE: process.env.TEMMO_TEST_TIMEOUT_SCALE || TEST_TIMEOUT_SCALE };
  const concurrency = `--test-concurrency=${availableParallelism()}`;
  const run = spawnSync(process.execPath, ["--test", "--test-timeout=300000", concurrency, "--test-global-setup=test/helpers/global-setup.mjs", ...process.argv.slice(2)], {
    cwd: root, stdio: "inherit", env,
  });
  if (run.error) throw run.error;
  process.exitCode = run.status ?? 1;
} finally {
  rmSync(home, { recursive: true, force: true });
}

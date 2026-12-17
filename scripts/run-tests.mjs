#!/usr/bin/env node
// `npm test`: node --test with as many files at once as the host's free cores allow, and the runner and bus timeouts
// scaled (lib/test-timeouts.ts). Arguments pass to node --test. Importing this file runs nothing.
import { spawnSync } from "node:child_process";
import { availableParallelism, loadavg } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { TEST_TIMEOUT_SCALE, testConcurrency } from "../lib/test-timeouts.ts";

const root = fileURLToPath(new URL("..", import.meta.url));

/** Runs node --test with args; returns the exit code (1 when node was killed by a signal). */
export function main(args, env = process.env) {
  const concurrency = testConcurrency({ cpus: availableParallelism(), load: loadavg()[0], env });
  const run = spawnSync(process.execPath, ["--test", "--test-timeout=300000", `--test-concurrency=${concurrency}`, "--test-global-setup=test/helpers/global-setup.mjs", ...args], {
    cwd: root, stdio: "inherit", env: { ...env, TEMMO_TEST_TIMEOUT_SCALE: env.TEMMO_TEST_TIMEOUT_SCALE || TEST_TIMEOUT_SCALE },
  });
  if (run.error) throw run.error;
  return run.status ?? 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));

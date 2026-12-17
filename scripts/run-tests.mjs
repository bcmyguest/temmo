// npm test: node --test under a scratch HOME, XDG and CODEX_HOME, the env the recorded verify uses (verifyEnv), so a
// test that reads the operator's ~/.config/temmo or ~/.codex never sees them. The scratch dir is removed afterwards,
// and the child's exit code is the result. File arguments pass through: npm test -- test/config.test.mjs.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyEnv } from "../lib/verify-record.ts";

// --test-concurrency caps the files at once: at the default (one per CPU) a loaded host times out the runner and git tests.
export const TEST_FLAGS = ["--test", "--test-timeout=300000", "--test-concurrency=8", "--test-global-setup=test/helpers/global-setup.mjs"];

/**
 * Runs node --test with args under a fresh scratch HOME and returns the child's exit code (1 when it was killed by a
 * signal or could not start). run and env are injectable for the tests; run defaults to spawnSync with inherited stdio.
 */
export function runTests(args, { run = spawnSync, env = process.env } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "temmo-test-"));
  try {
    const home = join(dir, "home");
    mkdirSync(join(home, ".config"), { recursive: true });
    const r = run(process.execPath, [...TEST_FLAGS, ...args], { env: verifyEnv(home, env), stdio: "inherit" });
    if (r.error) throw r.error;
    return r.status ?? 1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  process.exitCode = runTests(process.argv.slice(2));
}

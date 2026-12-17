#!/usr/bin/env node
// `npm test`: node --test once the host has free cores, with as many files at once as those cores allow, and the runner
// and bus timeouts scaled (lib/test-timeouts.ts). It runs under the env the recorded verify runs in (verifyEnv): a scratch
// HOME and XDG config, no operator git config; the scratch HOME is removed when the run ends. Postgres tests skip unless
// the caller has a Postgres password (testEnv).
// Arguments pass to node --test. Importing this file runs nothing.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { availableParallelism, homedir, loadavg, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { verifyEnv } from "../lib/verify-record.ts";
import { TEST_TIMEOUT_SCALE, testConcurrency, waitForCores, withoutConcurrency } from "../lib/test-timeouts.ts";

const START_WAIT_MS = 20 * 60_000;
export const TEST_FILES = "test/**/*.test.mjs";
const root = fileURLToPath(new URL("..", import.meta.url));

/**
 * The node --test argv for npm test. --test-force-exit ends a file once its tests finish even when a handle keeps its
 * event loop alive: --test-timeout cancels a stuck test, but without it that file's process, and the whole run, hang.
 */
export function nodeTestArgs(concurrency, args) {
  const rest = withoutConcurrency(args);
  // Without file arguments node --test also runs test/helpers/*.mjs, and a helper's root after() hook hangs under --test-force-exit.
  const files = rest.some((arg) => /\.[cm]?js$/.test(arg) || arg.includes("*")) ? [] : [TEST_FILES];
  return ["--test", "--test-timeout=300000", "--test-force-exit", `--test-concurrency=${concurrency}`, "--test-global-setup=test/helpers/global-setup.mjs", ...rest, ...files];
}

/**
 * The tests' env: verifyEnv in the scratch home, plus CI and the caller's TEMMO_PG_*. A pg-password in the caller's config
 * dir (CI's tests.yml writes one beside its Postgres) is passed as TEMMO_PG_PASSWORD_FILE and the Postgres tests run;
 * without one TEMMO_PG_PORT=1 keeps them skipped. The recorded verify calls npm test with a scratch HOME, so it skips them.
 */
export function testEnv(home, env = process.env) {
  const out = { ...verifyEnv(home, env), TEMMO_TEST_TIMEOUT_SCALE: env.TEMMO_TEST_TIMEOUT_SCALE || TEST_TIMEOUT_SCALE };
  const password = join(env.XDG_CONFIG_HOME || join(env.HOME || homedir(), ".config"), "temmo", "pg-password");
  if (!env.TEMMO_PG_PASSWORD_FILE && existsSync(password)) {
    delete out.TEMMO_PG_PORT;
    out.TEMMO_PG_PASSWORD_FILE = password;
  }
  for (const [key, value] of Object.entries(env)) if (value !== undefined && (key === "CI" || key.startsWith("TEMMO_PG_"))) out[key] = value;
  return out;
}

/** Runs node --test with args; returns the exit code (1 when node was killed by a signal). */
export async function main(args, env = process.env) {
  const cpus = availableParallelism();
  const waited = await waitForCores({ cpus, load: () => loadavg()[0], maxWaitMs: Number(env.TEMMO_TEST_START_WAIT_MS ?? START_WAIT_MS), sleep: async (ms) => { await wait(ms); } });
  if (waited >= 1000) console.error(`npm test: waited ${Math.round(waited / 1000)} s for the host's load to fall`);
  const concurrency = testConcurrency({ cpus, load: loadavg()[0], env });
  const home = mkdtempSync(join(tmpdir(), "temmo-test-home-"));
  try {
    const run = spawnSync(process.execPath, nodeTestArgs(concurrency, args), {
      cwd: root, stdio: "inherit", env: testEnv(home, env),
    });
    if (run.error) throw run.error;
    return run.status ?? 1;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main(process.argv.slice(2));

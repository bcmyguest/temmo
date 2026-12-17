// npm test: node --test under a scratch HOME, XDG and CODEX_HOME, so a test that reads the operator's ~/.config/temmo or
// ~/.codex never sees them. Everything else the caller set passes through unchanged (TEMMO_PG_*, CI, CHROME_PATH, FC_RUNS),
// so CI's Postgres tests still run. The scratch dir is removed afterwards, and the child's exit code is the result.
// File arguments pass through: npm test -- test/config.test.mjs.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { configDir } from "../lib/config.ts";
import { verifyEnv } from "../lib/verify-record.ts";

// --test-concurrency caps the files at once: at the default (one per CPU) a loaded host times out the runner and git tests.
export const TEST_FLAGS = ["--test", "--test-timeout=300000", "--test-concurrency=8", "--test-global-setup=test/helpers/global-setup.mjs"];
// Keys the scratch dir replaces; the rest of the env is the caller's. verifyEnv supplies the mise and cache paths
// (defaulting to the real HOME, so toolchain shims still find their installs) and the git isolation the recorded verify uses.
const ISOLATED = ["HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "CODEX_HOME"];
const KEEP_TEMMO = /^(TEMMO_PG_|TEMMO_BROWSER_TEST$)/;
const FROM_VERIFY = ["PATH", "XDG_CACHE_HOME", "npm_config_cache", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM"];

/** The child's env: the caller's, with the scratch HOME and the isolation verifyEnv gives. */
export function testEnv(home, env) {
  const iso = verifyEnv(home, env);
  // The operator's session identity (TEMMO_OWNED, TEMMO_PARENT, ...) would make tests think they run inside a managed session.
  const out = Object.fromEntries(Object.entries(env).filter(([k]) => !k.startsWith("TEMMO_") || KEEP_TEMMO.test(k)));
  for (const key of [...ISOLATED, ...FROM_VERIFY, ...Object.keys(iso).filter((k) => k.startsWith("MISE_"))]) if (iso[key] !== undefined) out[key] = iso[key];
  return out;
}

/**
 * Runs node --test with args under a fresh scratch HOME and returns the child's exit code (1 when it was killed by a
 * signal or could not start). run and env are injectable for the tests; run defaults to spawnSync with inherited stdio.
 * The operator's pg-password is copied into the scratch config, so the Postgres tests can still authenticate.
 */
export function runTests(args, { run = spawnSync, env = process.env } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "temmo-test-"));
  try {
    const home = join(dir, "home");
    const config = join(home, ".config");
    mkdirSync(join(config, "temmo"), { recursive: true });
    const realPg = join(configDir(env), "pg-password");
    if (env.HOME && existsSync(realPg)) copyFileSync(realPg, join(configDir({ XDG_CONFIG_HOME: config }), "pg-password"));
    const r = run(process.execPath, [...TEST_FLAGS, ...args], { env: testEnv(home, env), stdio: "inherit" });
    if (r.error) throw r.error;
    return r.status ?? 1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  process.exitCode = runTests(process.argv.slice(2));
}

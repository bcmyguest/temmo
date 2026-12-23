import { accessSync, constants, mkdirSync, mkdtempSync, readdirSync, rmSync, statfsSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ensureDatabase, pgReachable, pgUrl } from "../../lib/postgres.ts";
import { openWorkflows } from "../../lib/workflows.ts";
import { guardBeforeRun } from "../../lib/disk-guard.ts";

// Every test dir lands in one per-run dir, so leftovers are detected and removed at teardown.
let runDir;
let gitDir;
// Files the fakes share across tests (test/helpers/fake-openshell.mjs).
let sharedDir;
const MEMORY_DIR = "/dev/shm";
const MEMORY_MIN_FREE = 8e9;
const STALE_RUN_MS = 3_600_000;

export async function globalSetup() {
  // A full run fills disk; the guard alerts in the background and never holds the run.
  void guardBeforeRun("npm test", { log: (line) => console.error(line) });
  // A short prefix keeps Unix socket paths under the run dir within the 107-byte limit.
  runDir = mkdtempSync(path.join(testRoot(), "aic-"));
  process.env.TMPDIR = runDir;
  gitDir = mkdtempSync(path.join(os.tmpdir(), "aic-git-"));
  hermeticGit(process.env, gitDir);
  sharedDir = path.join(runDir, "shared");
  mkdirSync(sharedDir);
  // Every test process and child strips the same .ts modules; the first one's result serves the rest of the run.
  process.env.NODE_COMPILE_CACHE ||= path.join(gitDir, "compile-cache");
  await migrateTestDb();
}

/**
 * Where a run's scratch dirs go: memory, since hundreds of files each sync SQLite and git to disk. A TMPDIR the caller
 * set wins, and a container's small or read-only /dev/shm falls back to the temp dir. A killed run's dirs, which would
 * hold memory, are removed here once they are an hour old.
 */
export function testRoot({ env = process.env, dir = MEMORY_DIR, minFree = MEMORY_MIN_FREE, now = Date.now(), freeMemory = os.freemem() } = {}) {
  if (env.TMPDIR) return env.TMPDIR;
  try {
    accessSync(dir, constants.W_OK | constants.X_OK);
    for (const name of readdirSync(dir).filter((n) => n.startsWith("aic-"))) {
      const old = path.join(dir, name);
      if (now - (statSync(old, { throwIfNoEntry: false })?.mtimeMs ?? now) <= STALE_RUN_MS) continue;
      try { rmSync(old, { recursive: true, force: true }); } catch { /* another user's */ }
    }
    // The mount reports its size limit, not free memory.
    const { bavail, bsize } = statfsSync(dir);
    if (Math.min(bavail * bsize, freeMemory) >= minFree) return dir;
  } catch { /* no usable memory dir */ }
  return os.tmpdir();
}

/**
 * Points git at a test-only global config, so the operator's ~/.gitconfig (push options, signing, hooks) never reaches a
 * test's scratch repo. The file carries an identity at global scope, so a repo's own user.name still wins.
 */
export function hermeticGit(env, dir) {
  const file = path.join(dir, "gitconfig");
  writeFileSync(file, "[user]\n\tname = temmo-test\n\temail = temmo-test@example.com\n[commit]\n\tgpgsign = false\n");
  env.GIT_CONFIG_GLOBAL = file;
  env.GIT_CONFIG_NOSYSTEM = "1";
}

// A fresh test database (as on CI) would have every DBOS test file run the schema migration at once, which races
// (tuple concurrently updated, deadlock, duplicate schema); create and migrate it here, once. A copy of the env leaves the tests' own unchanged.
async function migrateTestDb() {
  const env = { ...process.env, TEMMO_PG_DATABASE: process.env.TEMMO_PG_DATABASE || "ai_collab_test" };
  if (env.TEMMO_PG_DATABASE === "ai_collab" || !(await pgReachable(env))) return;
  await ensureDatabase(env);
  await skipCommitSync(env);
  // Opening the engine creates the ai_collab schema; recover() launches DBOS, which migrates the dbos schema. With no
  // workflows registered the version guard and recovery touch no run.
  const wf = await openWorkflows({ engine: "dbos", pgUrl: pgUrl(env), applicationVersion: "aic-test-setup" });
  try { await wf.recover(); } finally { await wf.close(); }
}

/** Test rows need no crash safety: commits in the test database return without waiting for the disk. */
async function skipCommitSync(env) {
  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString: pgUrl(env) });
  await client.connect();
  try {
    // A new session shows the database's setting; runs that start together would collide on writing it again.
    const { rows } = await client.query("SHOW synchronous_commit");
    if (rows[0].synchronous_commit !== "off") await client.query(`ALTER DATABASE ${client.escapeIdentifier(env.TEMMO_PG_DATABASE)} SET synchronous_commit = off`);
  } catch (error) {
    if (!/concurrently updated/.test(String(error?.message))) throw error; // a run beside this one set it
  } finally { await client.end(); }
}

export async function globalTeardown() {
  rmSync(gitDir, { recursive: true, force: true, maxRetries: 3 });
  rmSync(sharedDir, { recursive: true, force: true });
  const leaked = readdirSync(runDir);
  rmSync(runDir, { recursive: true, force: true });
  if (!leaked.length) return;
  const message = `test run leaked ${leaked.length} temp entries:\n${leaked.join("\n")}`;
  console.error(message);
  throw new Error(message);
}

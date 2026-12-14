import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ensureDatabase, pgPasswordFile, pgReachable, pgUrl } from "../../lib/postgres.ts";
import { openWorkflows } from "../../lib/workflows.ts";
import { guardBeforeRun } from "../../lib/disk-guard.ts";
import { linkNodeModules } from "../../lib/verify-record.ts";

const ROOT = path.resolve(import.meta.dirname, "..", "..");

// Every test dir lands in one per-run dir, so leftovers are detected and removed at teardown.
let runDir;
let gitDir;
let unlinkRoot = () => {};

export async function globalSetup() {
  // A full run fills disk; the guard alerts in the background and never holds the run.
  void guardBeforeRun("npm test", { log: (line) => console.error(line) });
  // A short prefix keeps Unix socket paths under the run dir within the 107-byte limit.
  runDir = mkdtempSync(path.join(os.tmpdir(), "aic-"));
  process.env.TMPDIR = runDir;
  gitDir = mkdtempSync(path.join(os.tmpdir(), "aic-git-"));
  hermeticGit(process.env, gitDir);
  hermeticConfig(process.env, gitDir);
  hermeticHome(process.env, gitDir);
  for (const name of OPERATOR_ENV) delete process.env[name];
  unlinkRoot = linkRootNodeModules(ROOT);
  await migrateTestDb();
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

// Operator switches a recorded verify inherits from the runner's env; the tests pin the behaviour without them.
const OPERATOR_ENV = ["TEMMO_ALLOW_HOST_AGENT"];

/**
 * Points XDG_CONFIG_HOME at an empty dir, so the operator's ~/.config/temmo (sandbox-hosts.json, projects.json,
 * defaults.json) never reaches a test that reads config from the process env. A test that needs a config writes its own.
 * The Postgres password file is the exception: the test database needs it.
 */
export function hermeticConfig(env, dir) {
  // The test database's password stays where the operator keeps it; only a file that exists is named, so none is created.
  const password = pgPasswordFile(env);
  if (!env.TEMMO_PG_PASSWORD_FILE && existsSync(password)) env.TEMMO_PG_PASSWORD_FILE = password;
  const config = path.join(dir, "config");
  mkdirSync(config, { recursive: true });
  env.XDG_CONFIG_HOME = config;
}

/**
 * Points HOME at an empty dir, after hermeticConfig has named the Postgres password file: a test that passes loadConfig an
 * env without HOME reads os.homedir(), and the operator's ~/.config/temmo/projects.json would set its url.
 */
export function hermeticHome(env, dir) {
  const home = path.join(dir, "home");
  mkdirSync(home, { recursive: true });
  env.HOME = home;
}

// A fresh test database (as on CI) would have every DBOS test file run the schema migration at once, which races
// (tuple concurrently updated, deadlock, duplicate schema); create and migrate it here, once. A copy of the env leaves the tests' own unchanged.
async function migrateTestDb() {
  const env = { ...process.env, TEMMO_PG_DATABASE: process.env.TEMMO_PG_DATABASE || "ai_collab_test" };
  if (env.TEMMO_PG_DATABASE === "ai_collab" || !(await pgReachable(env))) return;
  await ensureDatabase(env);
  // Opening the engine creates the ai_collab schema; recover() launches DBOS, which migrates the dbos schema. With no
  // workflows registered the version guard and recovery touch no run.
  const wf = await openWorkflows({ engine: "dbos", pgUrl: pgUrl(env), applicationVersion: "aic-test-setup" });
  try { await wf.recover(); } finally { await wf.close(); }
}

/**
 * A checkout with no node_modules of its own (the host's verify worktree) resolves imports from an ancestor, but tests
 * that start node_modules/.bin/<tool> (tla-tie's danger) need it at the root. Returns the undo.
 */
export function linkRootNodeModules(root) {
  const linked = linkNodeModules(root);
  return () => { if (linked) rmSync(linked, { force: true }); };
}

export async function globalTeardown() {
  unlinkRoot();
  rmSync(gitDir, { recursive: true, force: true });
  const leaked = readdirSync(runDir);
  rmSync(runDir, { recursive: true, force: true });
  if (!leaked.length) return;
  const message = `test run leaked ${leaked.length} temp entries:\n${leaked.join("\n")}`;
  console.error(message);
  throw new Error(message);
}

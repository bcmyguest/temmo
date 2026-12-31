// The recorded verify on a PR (docs/harness2-v2.md step 2): the host runs `harness verify` on the branch head in the
// branch's own checkout, then writes its output and HEAD sha into the PR body, where recorded-verify.yml reads them.
// It runs from the runner's copy of harness-core, so a branch that predates harness-core still gets a record. A new
// push writes a new record; the record names the sha it ran on, so a later push fails the check until it is refreshed.
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { LandRun } from "./land.ts";
import { type Book, failureOf, trackWork } from "./task-now.ts";

const HARNESS_BIN = fileURLToPath(new URL("../harness-core/bin/harness.mjs", import.meta.url));
/** The line a record made in the hermetic env carries; a failing record without it predates the env and is re-run once. */
// v2: v1 hid mise's installs behind the scratch HOME, so every npm shim failed; its records are re-run too.
export const HERMETIC_LINE = "- env: hermetic v2 (scratch HOME and config, no operator git config, Postgres tests skipped)";
// What the checks keep from the runner's env: tools on PATH and locale. Everything else (TEMMO_*, tokens, sockets) stays out.
const KEEP_ENV = ["PATH", "LANG", "LANGUAGE", "TZ", "TERM", "USER", "LOGNAME", "SHELL", "HARNESS_VERIFY_CMD"];

// oxlint-disable-next-line typescript/no-explicit-any -- gh prints JSON
type Json = any;

/**
 * The env the checks run in, matching CI's test job: a scratch HOME, XDG_CONFIG_HOME and CODEX_HOME, no operator git
 * config (a global push option or signing key breaks the tests' scratch repos), and TEMMO_PG_PORT=1 so the Postgres
 * tests skip instead of reaching the operator's live database. Caches stay shared, so npm and prek do not re-download.
 */
export function verifyEnv(home: string, from: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(from)) if (value !== undefined && (KEEP_ENV.includes(key) || key.startsWith("LC_"))) env[key] = value;
  const realHome = from.HOME || homedir();
  const xdg = (key: string, dir: string) => from[key] || join(realHome, dir);
  // Version-manager shims (mise) on PATH find their installs under the real HOME, so the tool dirs keep it and the
  // runner's own node directory goes first: node, npm and npx resolve to it without a shim.
  const mise = {
    MISE_DATA_DIR: from.MISE_DATA_DIR || join(xdg("XDG_DATA_HOME", ".local/share"), "mise"),
    MISE_CONFIG_DIR: from.MISE_CONFIG_DIR || join(xdg("XDG_CONFIG_HOME", ".config"), "mise"),
    MISE_STATE_DIR: from.MISE_STATE_DIR || join(xdg("XDG_STATE_HOME", ".local/state"), "mise"),
    MISE_CACHE_DIR: from.MISE_CACHE_DIR || join(xdg("XDG_CACHE_HOME", ".cache"), "mise"),
  };
  return {
    ...env, ...mise,
    PATH: [dirname(process.execPath), env.PATH].filter(Boolean).join(delimiter),
    HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".local", "share"), XDG_STATE_HOME: join(home, ".local", "state"), CODEX_HOME: join(home, ".codex"),
    XDG_CACHE_HOME: from.XDG_CACHE_HOME || join(realHome, ".cache"), npm_config_cache: from.npm_config_cache || join(realHome, ".npm"),
    GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", TEMMO_PG_PORT: "1",
  };
}

/** ok: the checks passed at sha and the record says so. A failing check is still recorded, with its exit code. */
export type VerifyRecord = { ok: boolean; sha?: string; exitCode?: number; error?: string };

const lastLine = (text: string): string => text.trim().split("\n").pop() ?? "";
const readText = (file: string): string | null => { try { return readFileSync(file, "utf8"); } catch { return null; } };

/**
 * Whether node_modules, by npm's own record of it (node_modules/.package-lock.json), lacks a package version that
 * package-lock.json names. Optional packages are skipped (platform builds are absent by design); a lockfile without
 * packages, or one that does not parse, counts as current.
 */
export function staleNodeModules(lock: string, installed: string | null): boolean {
  let wanted: Record<string, { version?: string; optional?: boolean; link?: boolean }>;
  try { wanted = JSON.parse(lock).packages ?? {}; } catch { return false; }
  const entries = Object.entries(wanted).filter(([key, meta]) => key.startsWith("node_modules/") && meta?.version && !meta.optional && !meta.link);
  if (!entries.length) return false;
  let have: Record<string, { version?: string }>;
  try { have = JSON.parse(installed ?? "").packages ?? {}; } catch { return true; }
  return entries.some(([key, meta]) => have[key]?.version !== meta.version);
}

/**
 * Gives a checkout without node_modules the dependencies its lockfile names, as CI's `npm ci` does: a link to the main
 * checkout's node_modules when the lockfiles match, else `npm ci` in the tree. Returns what to undo, or an error.
 */
export async function prepareNodeModules(cwd: string, run: LandRun, env: NodeJS.ProcessEnv): Promise<{ undo: () => void; error?: string }> {
  const none = { undo: () => {} };
  const lock = readText(join(cwd, "package-lock.json"));
  const target = join(cwd, "node_modules");
  if (lock === null) return none;
  let present = false;
  try { lstatSync(target); present = true; } catch { /* missing: install below */ }
  if (present) {
    if (!staleNodeModules(lock, readText(join(target, ".package-lock.json")))) return none;
    // An install from an older lockfile lacks the branch's new dependencies; refresh it in place, as the branch needs it anyway.
    const refreshed = await run("npm", ["ci", "--no-audit", "--no-fund"], { cwd, env, encoding: "utf8" }).catch((error: Error) => ({ status: 1, stdout: "", stderr: error.message }));
    return refreshed.status === 0 ? none : { undo: () => {}, error: `npm ci failed in ${cwd} (its node_modules did not match package-lock.json): ${lastLine(refreshed.stderr || refreshed.stdout) || `exit ${refreshed.status}`}` };
  }
  const common = await run("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, encoding: "utf8" }).catch(() => null);
  const main = common?.status === 0 ? dirname(common.stdout.trim()) : "";
  if (main && main !== cwd && existsSync(join(main, "node_modules")) && readText(join(main, "package-lock.json")) === lock) {
    symlinkSync(join(main, "node_modules"), target);
    return { undo: () => rmSync(target, { force: true }) };
  }
  const undo = () => rmSync(target, { recursive: true, force: true });
  const installed = await run("npm", ["ci", "--no-audit", "--no-fund"], { cwd, env, encoding: "utf8" }).catch((error: Error) => ({ status: 1, stdout: "", stderr: error.message }));
  if (installed.status === 0) return { undo };
  undo();
  return { undo: () => {}, error: `npm ci failed in ${cwd}: ${lastLine(installed.stderr || installed.stdout) || `exit ${installed.status}`}` };
}

// Marks the record in body as made in the hermetic env, after its command line.
function markHermetic(body: string): string {
  return body.replace(/^(<!-- harness-verify:start -->[\s\S]*?^- command: .*)$/m, `$1\n${HERMETIC_LINE}`);
}

/**
 * Records the verify for the PR at url on the checkout cwd, whose HEAD is the PR head. Failures do not throw: the PR
 * stays open and the record says why it is missing, so the author sees it instead of a refused push. `book` names the task
 * that shows the verify while it runs, and its result.
 */
export async function writeVerifyRecord({ url, cwd, run, book }: { url: string; cwd: string; run: LandRun; book?: Book }): Promise<VerifyRecord> {
  const head = await run("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" }).catch(() => null);
  const sha = head?.status === 0 ? head.stdout.trim() : "";
  if (!sha) return { ok: false, error: `no HEAD to verify in ${cwd}` };
  const pr = /\/pull\/(\d+)/.exec(url)?.[1];
  return trackWork(book, { step: "check", text: pr ? `verifying #${pr}` : "verifying", head: sha }, () => recordAt(sha, url, cwd, run),
    result => result.ok ? { text: pr ? `verify passed for #${pr}` : "verify passed" } : { text: pr ? `verify of #${pr}` : "verify", failure: failureOf("verify failed", result.error) });
}

async function recordAt(sha: string, url: string, cwd: string, run: LandRun): Promise<VerifyRecord> {
  // Loaded here, not at import: an app copy without harness-core/ (an older sandbox upload) gets a failed record, not a broken landing module.
  const core = await import("../harness-core/verify.mjs").catch(() => null);
  if (!core) return { ok: false, sha, error: "harness-core is missing from this copy" };
  const dir = mkdtempSync(join(tmpdir(), "temmo-verify-"));
  let undo = () => {};
  try {
    const home = join(dir, "home");
    mkdirSync(join(home, ".config"), { recursive: true });
    const env = verifyEnv(home);
    const bodyFile = join(dir, "body.md");
    const view = await run("gh", ["pr", "view", url, "--json", "body"], { cwd, encoding: "utf8" }).catch(() => null);
    if (view?.status !== 0) return { ok: false, sha, error: `gh pr view failed: ${lastLine(view?.stderr ?? "") || "no answer"}` };
    writeFileSync(bodyFile, String(JSON.parse(view.stdout).body ?? ""));
    const deps = await prepareNodeModules(cwd, run, env);
    undo = deps.undo;
    if (deps.error) return { ok: false, sha, error: deps.error };
    // harness verify --body-file upserts the record into the file; it exits non-zero on a failing check, after recording it.
    const verified = await run(process.execPath, [HARNESS_BIN, "verify", "--body-file", bodyFile], { cwd, env, encoding: "utf8" }).catch((error: Error) => ({ status: 1, stdout: "", stderr: error.message }));
    const record = core.parseRecord(readFileSync(bodyFile, "utf8"));
    if (record?.sha !== sha) {
      return { ok: false, sha, error: `harness verify recorded nothing at ${sha}: ${lastLine(verified.stderr || verified.stdout) || `exit ${verified.status}`}` };
    }
    writeFileSync(bodyFile, markHermetic(readFileSync(bodyFile, "utf8")));
    const edited = await run("gh", ["pr", "edit", url, "--body-file", bodyFile], { cwd, encoding: "utf8" }).catch(() => null);
    if (edited?.status !== 0) return { ok: false, sha, error: `gh pr edit failed: ${lastLine(edited?.stderr ?? "") || "no answer"}` };
    return record.exitCode === 0 ? { ok: true, sha, exitCode: 0 } : { ok: false, sha, exitCode: record.exitCode, error: `recorded verify failed with exit ${record.exitCode}` };
  } catch (error) {
    return { ok: false, sha, error: `verify record failed: ${(error as Error).message}` };
  } finally {
    undo();
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Records the verify for url at rev in a detached temp worktree of the repo at cwd, removed afterwards. */
export async function verifyAt(url: string, cwd: string, rev: string, run: LandRun, book?: Book): Promise<VerifyRecord> {
  const dir = mkdtempSync(join(tmpdir(), "temmo-verify-branch-"));
  const tree = join(dir, "tree");
  try {
    const added = await run("git", ["worktree", "add", "--quiet", "--detach", tree, rev], { cwd, encoding: "utf8" });
    if (added.status !== 0) return { ok: false, error: `could not check out ${rev} to verify: ${lastLine(String(added.stderr ?? "")) || `exit ${added.status}`}` };
    return await writeVerifyRecord({ url, cwd: tree, run, book });
  } finally {
    await run("git", ["worktree", "remove", "--force", tree], { cwd, encoding: "utf8" }).catch(() => null);
    rmSync(dir, { recursive: true, force: true });
    await run("git", ["worktree", "prune"], { cwd, encoding: "utf8" }).catch(() => null);
  }
}

/**
 * Re-records, once, each open team/* PR whose record failed at its head before the hermetic env existed: those records
 * failed on the runner's env (no node_modules, the operator's config), not on the code. Runs serially from the repo at
 * cwd; a record made in the hermetic env, passing or failing, is left alone. Returns one line per PR it touched.
 */
export async function rerecordStaleVerifies({ cwd, run, log = () => {} }: { cwd: string; run: LandRun; log?: (line: string) => void }): Promise<string[]> {
  const core = await import("../harness-core/verify.mjs").catch(() => null);
  if (!core) return [];
  const list = await run("gh", ["pr", "list", "--state", "open", "--base", "main", "--json", "number,url,headRefName,headRefOid,body", "--limit", "100"], { cwd, encoding: "utf8" }).catch(() => null);
  let prs: Json[] = [];
  try { prs = list?.status === 0 ? JSON.parse(list.stdout) : []; } catch { prs = []; }
  const out: string[] = [];
  for (const pr of prs) {
    if (!String(pr.headRefName).startsWith("team/")) continue;
    const record = core.parseRecord(pr.body);
    if (!record || record.sha !== pr.headRefOid || record.exitCode === 0 || String(pr.body).includes(HERMETIC_LINE)) continue;
    const ref = `refs/temmo/verify/${pr.number}`;
    const fetched = await run("git", ["fetch", "--quiet", "origin", `+refs/pull/${pr.number}/head:${ref}`], { cwd, encoding: "utf8" }).catch(() => null);
    const result: VerifyRecord = fetched?.status === 0
      ? await verifyAt(pr.url, cwd, pr.headRefOid, run)
      : { ok: false, error: `git fetch of #${pr.number} failed: ${lastLine(String(fetched?.stderr ?? "")) || "no answer"}` };
    await run("git", ["update-ref", "-d", ref], { cwd, encoding: "utf8" }).catch(() => null);
    const line = `re-recorded verify on #${pr.number} at ${String(pr.headRefOid).slice(0, 12)}: ${result.ok ? "passed" : result.error ?? `exit ${result.exitCode}`}`;
    log(line);
    out.push(line);
  }
  return out;
}

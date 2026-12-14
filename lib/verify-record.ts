// The recorded verify on a PR (docs/harness2-v2.md step 2): the host runs `harness verify` on the branch head in the
// branch's own checkout, then writes its output and HEAD sha into the PR body, where recorded-verify.yml reads them.
// It runs from the runner's copy of harness-core, so a branch that predates harness-core still gets a record. A new
// push writes a new record; the record names the sha it ran on, so a later push fails the check until it is refreshed.
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { LandRun } from "./land.ts";

const HARNESS_BIN = fileURLToPath(new URL("../harness-core/bin/harness.mjs", import.meta.url));

// The checks run without the operator's git config: a global push option or signing key breaks the tests' scratch repos.
const VERIFY_ENV = (): NodeJS.ProcessEnv => ({ ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" });

/**
 * ok: the checks passed at sha and the record says so. A failing check is still recorded, with its exit code, and excerpt
 * carries what failed: a sandboxed author has no gh to read the record in the PR body.
 */
export type VerifyRecord = { ok: boolean; sha?: string; exitCode?: number; error?: string; excerpt?: string };

const lastLine = (text: string): string => text.trim().split("\n").pop() ?? "";

const hasEntry = (path: string): boolean => { try { lstatSync(path); return true; } catch { return false; } };

/**
 * A checkout with no node_modules entry of its own (a worktree under the host checkout) resolves imports from an
 * ancestor's node_modules, but a test that runs node_modules/.bin/<tool> finds nothing (PR #328: tla-tie's danger never
 * started). Links that ancestor's node_modules into cwd for the run; returns the link to remove, or null.
 */
export function linkNodeModules(cwd: string): string | null {
  const own = join(cwd, "node_modules");
  if (hasEntry(own)) return null;
  for (let dir = dirname(cwd); dir !== dirname(dir); dir = dirname(dir)) {
    if (!existsSync(join(dir, "node_modules"))) continue;
    try { symlinkSync(join(dir, "node_modules"), own); return own; } catch { return null; }
  }
  return null;
}

/**
 * Records the verify for the PR at url on the checkout cwd, whose HEAD is the PR head. Failures do not throw: the PR
 * stays open and the record says why it is missing, so the author sees it instead of a refused push.
 */
export async function writeVerifyRecord({ url, cwd, run }: { url: string; cwd: string; run: LandRun }): Promise<VerifyRecord> {
  const head = await run("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" }).catch(() => null);
  const sha = head?.status === 0 ? head.stdout.trim() : "";
  if (!sha) return { ok: false, error: `no HEAD to verify in ${cwd}` };
  // Loaded here, not at import: an app copy without harness-core/ (an older sandbox upload) gets a failed record, not a broken landing module.
  const core = await import("../harness-core/verify.mjs").catch(() => null);
  if (!core) return { ok: false, sha, error: "harness-core is missing from this copy" };
  const dir = mkdtempSync(join(tmpdir(), "temmo-verify-"));
  const linked = linkNodeModules(cwd);
  try {
    const bodyFile = join(dir, "body.md");
    const view = await run("gh", ["pr", "view", url, "--json", "body"], { cwd, encoding: "utf8" }).catch(() => null);
    if (view?.status !== 0) return { ok: false, sha, error: `gh pr view failed: ${lastLine(view?.stderr ?? "") || "no answer"}` };
    writeFileSync(bodyFile, String(JSON.parse(view.stdout).body ?? ""));
    // harness verify --body-file upserts the record into the file; it exits non-zero on a failing check, after recording it.
    const verified = await run(process.execPath, [HARNESS_BIN, "verify", "--body-file", bodyFile], { cwd, env: VERIFY_ENV(), encoding: "utf8" }).catch((error: Error) => ({ status: 1, stdout: "", stderr: error.message }));
    const record = core.parseRecord(readFileSync(bodyFile, "utf8"));
    if (record?.sha !== sha) {
      return { ok: false, sha, error: `harness verify recorded nothing at ${sha}: ${lastLine(verified.stderr || verified.stdout) || `exit ${verified.status}`}` };
    }
    const edited = await run("gh", ["pr", "edit", url, "--body-file", bodyFile], { cwd, encoding: "utf8" }).catch(() => null);
    if (edited?.status !== 0) return { ok: false, sha, error: `gh pr edit failed: ${lastLine(edited?.stderr ?? "") || "no answer"}` };
    if (record.exitCode === 0) return { ok: true, sha, exitCode: 0 };
    const excerpt = core.recordExcerpt?.(readFileSync(bodyFile, "utf8")) ?? "";
    return { ok: false, sha, exitCode: record.exitCode, error: `recorded verify failed with exit ${record.exitCode}`, ...(excerpt ? { excerpt } : {}) };
  } catch (error) {
    return { ok: false, sha, error: `verify record failed: ${(error as Error).message}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
    if (linked) try { unlinkSync(linked); } catch { /* already gone */ }
  }
}

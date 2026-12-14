// The one place lib/ pushes a branch. A push that moves a PR head also records the verify on the PR it opens or moves
// (docs/approvals.md). The record names the pushed commit and is verified in a detached temporary worktree at that
// commit, never the checkout's own HEAD. A failed record is reported in the result; it never fails the push, nor the
// sweep or request that made it.
import { existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LandRun } from "./land.ts";
import { writeVerifyRecord, type VerifyRecord } from "./verify-record.ts";

type PushResult = Awaited<ReturnType<LandRun>>;

/** origin's branch has commits this one lacks: a non-fast-forward rejection, never a forced push. */
export const rejectedNonFastForward = (result: { stderr?: unknown }): boolean => /\(fetch first\)|non-fast-forward/.test(String(result.stderr ?? ""));

export type PrHeadPush<T extends { url: string }> = {
  run: LandRun;
  /** The checkout the head is pushed from; the push, the rev-parse of from and the temporary worktrees all run here. */
  cwd: string;
  /** The local ref or HEAD to push, e.g. refs/heads/team/x. */
  from: string;
  /** The origin branch that receives the head. */
  to: string;
  /** Force-with-lease: origin must still hold this sha at to. Without it the push never forces. */
  lease?: string;
  /** On a rejected non-fast-forward, how many `<to>-r<n>` branches to try in turn; 0 for none. */
  rewrites?: number;
  /** The checkout whose node_modules the verify runs with (linked into its temporary worktree); defaults to cwd. */
  modules?: string;
  /** Runs after a successful push, with the branch the head landed on; returns the PR it is on. Absent: no record. */
  open?: (target: string) => Promise<T>;
};

export type PrHeadResult<T> = { target: string; pushed: PushResult; open?: T; verify?: VerifyRecord };

/** Pushes the head, then records the verify on the PR open returns. Only a rejected non-fast-forward reaches the rewrite names. */
export async function pushPrHead<T extends { url: string }>({ run, cwd, from, to, lease, rewrites = 0, modules = cwd, open }: PrHeadPush<T>): Promise<PrHeadResult<T>> {
  const attempt = (target: string): Promise<PushResult> => run("git", [
    "push", ...(lease ? ["--quiet", `--force-with-lease=refs/heads/${target}:${lease}`] : []), "origin", `${from}:refs/heads/${target}`,
  ], { cwd, encoding: "utf8" });
  let target = to;
  let pushed = await attempt(target);
  for (let n = 1; pushed.status !== 0 && rewrites > 0 && rejectedNonFastForward(pushed) && n <= rewrites; n++) {
    target = `${to}-r${n}`;
    pushed = await attempt(target);
    if (pushed.status === 0 || !rejectedNonFastForward(pushed)) break;
  }
  if (pushed.status !== 0 || !open) return { target, pushed };
  const sha = await commitOf(run, cwd, from);
  const opened = await open(target);
  const verify = sha ? await verifyAt({ run, cwd, modules, sha, url: opened.url }) : { ok: false, error: `no commit ${from} to verify` };
  return { target, pushed, open: opened, verify };
}

const SHA = /^[0-9a-f]{40}$/;
const lastLine = (text: string): string => text.trim().split("\n").pop() ?? "";

async function commitOf(run: LandRun, cwd: string, from: string): Promise<string> {
  const result = await run("git", ["rev-parse", "--verify", "-q", `${from}^{commit}`], { cwd, encoding: "utf8" }).catch(() => null);
  const sha = result?.status === 0 ? String(result.stdout).trim() : "";
  return SHA.test(sha) ? sha : "";
}

/** The record for sha on url: a detached temporary worktree at sha, with modules' node_modules linked in, removed after. */
async function verifyAt({ run, cwd, modules, sha, url }: { run: LandRun; cwd: string; modules: string; sha: string; url: string }): Promise<VerifyRecord> {
  const dir = mkdtempSync(join(tmpdir(), "temmo-verify-head-"));
  const tree = join(dir, "tree");
  try {
    const added = await run("git", ["worktree", "add", "--quiet", "--detach", tree, sha], { cwd, encoding: "utf8" }).catch(() => null);
    if (added?.status !== 0) return { ok: false, sha, error: `could not check out ${sha} to verify: ${lastLine(String(added?.stderr ?? "")) || "no answer"}` };
    const nodeModules = join(modules, "node_modules");
    if (existsSync(nodeModules)) symlinkSync(nodeModules, join(tree, "node_modules"));
    return await writeVerifyRecord({ url, cwd: tree, run });
  } catch (error) {
    return { ok: false, sha, error: `verify record failed: ${(error as Error).message}` };
  } finally {
    await run("git", ["worktree", "remove", "--force", tree], { cwd, encoding: "utf8" }).catch(() => null);
    rmSync(dir, { recursive: true, force: true });
    await run("git", ["worktree", "prune"], { cwd, encoding: "utf8" }).catch(() => null);
  }
}

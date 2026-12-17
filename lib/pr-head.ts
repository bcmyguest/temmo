// The one way lib/ pushes to a PR head: a branch a PR is open from. pushPrHead pushes the head, opens or updates its PR,
// and records the verify on that PR at the pushed commit (docs/harness2-v2.md step 2), so a head moves only with its
// record. A record that fails comes back as a value, never a throw: the PR stays open and the caller tells its author why.
// pushBranch is the bare push of a branch that has no PR. test/pr-head-single-path.test.mjs fails on any other push.
import { LandRefused } from "./merge-gate.ts";
import type { LandRun } from "./land.ts";
import { verifyAt, type VerifyRecord } from "./verify-record.ts";

type HeadPush = {
  run: LandRun;
  cwd: string;
  /** The local ref or sha being pushed, in cwd. */
  source: string;
  /** The branch on origin to push it to (refs/heads/<branch>). */
  branch: string;
  /** Let a non-fast-forward go to <branch>-r<n> instead of failing. Origin is never force-pushed. */
  rewrite?: boolean;
  /** The sha origin must still hold at refs/heads/<branch>; a push over any other head is refused (force-with-lease). */
  lease?: string;
};

const lastLine = (text = ""): string => text.trim().split("\n").pop() ?? "";

// git prints the cause above its last line ("error: failed to push some refs"): a rejected ref, a remote message or a
// fatal line. Keep those and name the cause, so the agent or operator sees why the push was refused.
export function pushFailure(branch: string, result: { status: number | null; stderr?: unknown }): Error {
  const lines = String(result.stderr ?? "").split("\n").map((line) => line.trim()).filter(Boolean);
  const causes = lines.filter((line) => /^(!|remote:|fatal:|error:)/.test(line) && !/^error: failed to push some refs/.test(line));
  const rejected = lines.some((line) => /\(fetch first\)|non-fast-forward/.test(line));
  const denied = lines.some((line) => /Permission denied|Authentication failed|Could not read from remote|does not appear to be a git repository/.test(line));
  const named = rejected ? "origin already has commits on this branch that this one lacks (non-fast-forward): fetch and rebase, or push a new branch name"
    : denied ? "origin is unreachable or refuses this host's credentials: an operator fix is needed" : "";
  const detail = [named, causes.join("; ")].filter(Boolean).join(" | ");
  return new Error(`git push ${branch} failed: ${detail || lastLine(String(result.stderr ?? "")) || `exit ${result.status}`}`);
}

/** origin's branch has commits this one lacks: a non-fast-forward rejection, never a forced push. */
const rejectedNonFastForward = (result: { stderr?: unknown }): boolean => /\(fetch first\)|non-fast-forward/.test(String(result.stderr ?? ""));

const REWRITE_BRANCH_TRIES = 9;

/** The first `<branch>-r<n>` origin accepts without force (n from 1 to REWRITE_BRANCH_TRIES); a taken name is rejected and skipped. */
async function pushRewriteBranch(source: string, branch: string, run: LandRun, cwd: string): Promise<string> {
  for (let n = 1; n <= REWRITE_BRANCH_TRIES; n++) {
    const target = `${branch}-r${n}`;
    const pushed = await run("git", ["push", "origin", `${source}:refs/heads/${target}`], { cwd, encoding: "utf8" });
    if (pushed.status === 0) return target;
    if (!rejectedNonFastForward(pushed)) throw pushFailure(target, pushed);
  }
  throw new LandRefused(`refusing to push ${branch}: ${REWRITE_BRANCH_TRIES} ${branch}-r<n> branches on origin are taken`);
}

/** Pushes the head and returns the branch name origin took it under. */
async function pushHead({ run, cwd, source, branch, rewrite = false, lease }: HeadPush): Promise<string> {
  const guard = lease ? [`--force-with-lease=refs/heads/${branch}:${lease}`] : [];
  const pushed = await run("git", ["push", ...guard, "origin", `${source}:refs/heads/${branch}`], { cwd, encoding: "utf8" });
  if (pushed.status === 0) return branch;
  if (!rewrite || !rejectedNonFastForward(pushed)) throw pushFailure(branch, pushed);
  return pushRewriteBranch(source, branch, run, cwd);
}

/** The bare push of a branch that has no PR (landing=branch): a refused push throws, and nothing is recorded. */
export async function pushBranch(push: Omit<HeadPush, "rewrite" | "lease">): Promise<void> {
  await pushHead(push);
}

/**
 * Pushes a PR head, then opens or updates its PR through openPr, which gets the branch origin took the head under and
 * whether it was rewritten to <branch>-r<n>. The record is written after openPr, because a body edit would drop it, and
 * at source, so it names the commit that was pushed. Returns what openPr returned and the record's verify.
 */
export async function pushPrHead<T extends { url: string }>(push: HeadPush & { openPr: (target: string, rewritten: boolean) => Promise<T> }): Promise<{ opened: T; verify: VerifyRecord }> {
  const { run, cwd, source, branch, openPr } = push;
  const target = await pushHead(push);
  const opened = await openPr(target, target !== branch);
  const verify = await verifyAt(opened.url, cwd, source, run).catch((error: Error): VerifyRecord => ({ ok: false, error: `verify record failed: ${error.message}` }));
  return { opened, verify };
}

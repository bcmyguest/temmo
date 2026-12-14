// The one place lib/ pushes a branch. A push that moves a PR head also writes the recorded verify on the PR it opens
// or moves (docs/approvals.md), so no caller can push a head and leave it without its record. A failed record is
// reported in the result; it never fails the push, nor the sweep that made it.
import type { LandRun } from "./land.ts";
import { writeVerifyRecord, type VerifyRecord } from "./verify-record.ts";

type PushResult = Awaited<ReturnType<LandRun>>;

/** origin's branch has commits this one lacks: a non-fast-forward rejection, never a forced push. */
export const rejectedNonFastForward = (result: { stderr?: unknown }): boolean => /\(fetch first\)|non-fast-forward/.test(String(result.stderr ?? ""));

export type PrHeadPush<T extends { url: string }> = {
  run: LandRun;
  /** The checkout the head is pushed from; its HEAD is the head the record names. */
  cwd: string;
  /** The local ref or HEAD to push, e.g. refs/heads/team/x. */
  from: string;
  /** The origin branch that receives the head. */
  to: string;
  /** Force-with-lease: origin must still hold this sha at to. Without it the push never forces. */
  lease?: string;
  /** On a rejected non-fast-forward, how many `<to>-r<n>` branches to try in turn; 0 for none. */
  rewrites?: number;
  /** Runs after a successful push, with the branch the head landed on; returns the PR it is on. Absent: no record. */
  open?: (target: string) => Promise<T>;
};

export type PrHeadResult<T> = { target: string; pushed: PushResult; open?: T; verify?: VerifyRecord };

/** Pushes the head, then records the verify on the PR open returns. Only a rejected non-fast-forward reaches the rewrite names. */
export async function pushPrHead<T extends { url: string }>({ run, cwd, from, to, lease, rewrites = 0, open }: PrHeadPush<T>): Promise<PrHeadResult<T>> {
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
  const opened = await open(target);
  return { target, pushed, open: opened, verify: await recordVerify(opened.url, cwd, run) };
}

async function recordVerify(url: string, cwd: string, run: LandRun): Promise<VerifyRecord> {
  try {
    return await writeVerifyRecord({ url, cwd, run });
  } catch (error) {
    return { ok: false, error: `verify record failed: ${(error as Error).message}` };
  }
}

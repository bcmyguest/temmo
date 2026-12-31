// One task given to several agents (docs/threads.md "Compare attempts"): what a session start and its record carry to say
// which comparison it belongs to. The comparison has its thread's id.
import { newBoxSuffix } from "./session-box.ts";
import { THREAD_ID } from "./threads.ts";
import { MAX_ATTEMPTS, REVIEWER } from "../web/lib/compare.ts";

/** Attempt n (1 to MAX_ATTEMPTS, or REVIEWER for the session that reviews them) of the comparison in thread `of`. */
export type Attempt = { of: string; n: number };
type Pick = { existing?: string; base?: string; branch?: string };

function bad(message: string): never {
  throw Object.assign(new Error(message), { status: 400 });
}

/** The attempt a start request names, or null when it names none; a malformed one is refused. */
export function attemptField(value: unknown): Attempt | null {
  if (value === undefined || value === null) return null;
  const { of, n } = value as Partial<Attempt>;
  if (typeof of !== "string" || !THREAD_ID.test(of) || !Number.isInteger(n) || Number(n) < REVIEWER || Number(n) > MAX_ATTEMPTS) bad("Invalid attempt");
  return { of, n: Number(n) };
}

/** The worktree pick of an attempt's start: its own branch at one full commit, and in OpenShell a sandbox of its own. */
export function attemptPick(value: unknown, place: string, pick: Pick): Pick & { attempt?: Attempt; box?: string } {
  const attempt = attemptField(value);
  if (!attempt) return pick;
  if (place !== "openshell" && place !== "worktree") bad("An attempt needs a worktree of its own");
  if (!pick.base || !pick.branch || pick.existing) bad("An attempt needs a base commit and a branch of its own");
  return { ...pick, attempt, ...(place === "openshell" ? { box: newBoxSuffix() } : {}) };
}

/** True for two sessions working on the same comparison: neither gets the other's messages. */
export function rivals(a: { attempt?: Attempt } | undefined, b: { attempt?: Attempt } | undefined): boolean {
  return Boolean(a?.attempt && b?.attempt && a.attempt.of === b.attempt.of);
}

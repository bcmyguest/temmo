// The one map from a PR (number, branch, head) to its task. The merge sweep (prTask), the forge path and the phone's PR
// list (lib/pr-flow.ts), the factory board, and the Home Land panel's merge tap (web/server/ui.ts) all read it, so a PR
// that one of them can merge or hold is the PR the others show. Approval at this head comes first (lib/approval.ts);
// the links after it only name the task that built or reviewed the PR and are not approvals.
import { headApproval } from "./approval.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- the task store and run files hold untyped records
type Json = any;
/** The pattern run file for a run id, or undefined when there is none. */
export type RunOf = (id: string) => Json | undefined;
/** The PR being linked: its number, the branch it is on and the head commit. */
export type PrRef = { number: number; branch: string; head: string };
/**
 * What the link reads beyond the task store: the reviewers trusted for the PR's branch, the pattern run that branch
 * belongs to (for its taskId and owners), and the progress author the approval rule reads.
 */
export type PrScope = { reviewers?: Set<string>; run?: Json; runOf?: RunOf; by?: string };

// team/<run id>, a lane branch request_pr pushed as team/<run id>--<slug>, or either with a -r<n> rewrite suffix.
const RUN_BRANCH = /^team\/([a-z0-9]{6,32})(?:[-/][\w.-]+)?$/;
/** The run id a team/* branch belongs to: team/<run id>, team/<run id>--<lane slug>, or a -r<n> rewrite of either; undefined otherwise. */
export function runOfBranch(branch: string): string | undefined {
  return RUN_BRANCH.exec(branch)?.[1];
}

/** The run file a team/* branch belongs to; undefined when the branch names no run or the file is missing. */
export function runOfPr(runOf: RunOf | undefined, branch: string): Json | undefined {
  const runId = runOfBranch(branch);
  return runId && runOf ? runOf(runId) : undefined;
}

/** Every session address a run file names for a role, instances first; run:<id> addresses are child runs, not sessions. */
export function roleAddresses(run: Json, role: string): string[] {
  return [...(run?.instances?.[role] ?? []), run?.sessions?.[role]].filter((address) => typeof address === "string" && address && !address.startsWith("run:"));
}

/**
 * The task a PR belongs to, in order: the task approving its head; the run's taskId; the build review of its branch taken
 * at this head (else the branch's review at any head); the one task whose progress names the PR's link or its branch;
 * the one task a reviewer of the run approved at any head; the one task a session of the run owns. Undefined when a step
 * finds none or several. Only the first step is an approval; the others say which task a PR is for.
 */
export function taskOfPr(tasks: Json[], pr: PrRef, scope: PrScope = {}): Json | undefined {
  const reviewers = scope.reviewers ?? new Set<string>();
  const approving = headApproval(tasks, { sha: pr.head, branch: pr.branch }, reviewers, scope.by);
  if (approving) return approving;
  const run = scope.run;
  if (typeof run?.taskId === "string") {
    const named = tasks.find((task) => task.id === run.taskId);
    if (named) return named;
  }
  // The build review of this branch: the one taken at this head, else (with a branch) the one on the branch at any head.
  const reviews = tasks.filter((task) => task.review && (!pr.branch || task.review.branch === pr.branch));
  const pick = (list: Json[]) => list.find((task) => task.review.decision?.action === "accept") ?? list[0];
  const atHead = reviews.filter((task) => task.review.commit === pr.head);
  if (atHead.length) return pick(atHead);
  if (pr.branch && reviews.length) return pick(reviews);
  // A factory lane records its feature's PR on the task it claimed; the PR's link or branch names that one task.
  const link = new RegExp(`/pull/${Number(pr.number)}(?!\\d)`);
  const names = (text: string) => link.test(text) || (Boolean(pr.branch) && text.split(/[\s,;()]+/).includes(pr.branch));
  const linked = tasks.filter((task) => (task.progress ?? []).some((entry: Json) => names(String(entry.text ?? ""))));
  if (linked.length === 1) return linked[0];
  if (linked.length > 1) return undefined;
  const approved = tasks.filter((task) => (task.progress ?? []).some((entry: Json) => reviewers.has(String(entry.by ?? "")) && /\bapproved [0-9a-f]{40}\b/.test(String(entry.text ?? ""))));
  if (approved.length === 1) return approved[0];
  if (approved.length > 1) return undefined;
  const sessions = new Set(Object.keys({ ...run?.instances, ...run?.sessions }).flatMap((role) => roleAddresses(run, role)));
  const owned = tasks.filter((task) => typeof task.owner === "string" && sessions.has(task.owner));
  return owned.length === 1 ? owned[0] : undefined;
}

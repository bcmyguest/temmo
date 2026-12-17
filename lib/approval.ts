// The one approval rule every merge path reads: the merge sweep, the forge's approve-and-land (forgePrOf) and mergePr.
// A head is approved by a reviewer of its run writing "approved <sha>" on a task (the sweep's trust bar, #206), or by the
// operator accepting the task's build review at that exact commit. Nobody else's word counts, and no approval carries to
// a later head unless the merge sweep restacked it with an unchanged patch-id.

// oxlint-disable-next-line typescript/no-explicit-any -- the task store holds untyped records
type Json = any;

/** Who wrote the restack and dropped-approval notes: the merge sweep's progress author. */
export const SWEEP_AUTHOR = "merge-sweep";
// The operator's review decision is written as "operator" or "operator:<login>" by the UI's review route.
const OPERATOR = /^operator(?::.+)?$/;
const SHA = /^[0-9a-f]{40}$/;

/** The task whose progress approves this head: "approved <sha>" written by one of the run's reviewers. */
export function approvedTask(tasks: Json[], headSha: string, reviewers: Set<string>): Json | undefined {
  return tasks.find((task) => (task.progress ?? []).some((entry: Json) => reviewers.has(String(entry.by ?? "")) && String(entry.text ?? "").split(/\s+/).join(" ").includes(`approved ${headSha}`)));
}

/** The task whose build review of this branch the operator accepted at exactly this head. */
export function operatorAccepted(tasks: Json[], headSha: string, branch: string): Json | undefined {
  return tasks.find(({ review }) => review && review.commit === headSha && review.branch === branch
    && review.decision?.action === "accept" && OPERATOR.test(String(review.decision.by ?? "")));
}

/** The PR head being approved: its commit and the branch it is on. */
export type Head = { sha: string; branch: string };

/**
 * The task approving this head: a reviewer's approval of it or the operator's accept of its branch's review there, or
 * one the sweep carried over a restack with an unchanged patch-id. A head whose approval the sweep dropped (restack
 * conflicted or changed the diff) has none.
 */
export function headApproval(tasks: Json[], head: Head, reviewers: Set<string>, by: string = SWEEP_AUTHOR, seen = new Set<string>()): Json | undefined {
  const headSha = head.sha;
  if (!SHA.test(String(headSha)) || seen.has(headSha)) return undefined;
  seen.add(headSha);
  const entries = tasks.flatMap((task) => (task.progress ?? []).filter((entry: Json) => String(entry.by ?? "") === by).map((entry: Json) => String(entry.text ?? "")));
  if (entries.some((text) => text.startsWith(`dropped approval ${headSha}`))) return undefined;
  const direct = approvedTask(tasks, headSha, reviewers) ?? operatorAccepted(tasks, headSha, head.branch);
  if (direct) return direct;
  const carried = entries.map((text) => /^restacked ([0-9a-f]{40}) as ([0-9a-f]{40})\b/.exec(text)).find((match) => match?.[2] === headSha);
  return carried ? headApproval(tasks, { sha: carried[1], branch: head.branch }, reviewers, by, seen) : undefined;
}

/** Whether this head is approved under the one rule. */
export function approvedAt(tasks: Json[], head: Head, reviewers: Set<string>, by: string = SWEEP_AUTHOR): boolean {
  return Boolean(headApproval(tasks, head, reviewers, by));
}

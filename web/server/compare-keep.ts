// Keeping one attempt: the choice is stored first and once, the thread takes over the kept agent's worktree and branch, then the
// other sessions close through the runner's own close, which saves their work. Branches and saved work are not touched.
import { attemptRecord, changeComparison } from "../../lib/comparison.ts";
import { checkoutOf } from "../../lib/git-checkout.ts";
import { runnerSocket } from "../../lib/runner-request.ts";
import { runTool } from "../../lib/sandbox.ts";
import { listOwned } from "../../lib/sessions/registry.ts";
import { REVIEWER, type ComparisonView, type Kept } from "../lib/compare.ts";
import { refuse, type CompareProject, type StartDeps } from "./compare-start.ts";

type Of = Pick<ComparisonView, "thread" | "kept">;

// Threads this server already gave their branch: a bus older than the fields drops them, and asking again would not help.
const followed = new Set<string>();

const keptRecord = ({ cfg }: CompareProject, { thread, kept }: Of) => (kept ? attemptRecord(listOwned(cfg), { of: thread, n: kept.n }) : undefined);

/** Makes the thread the kept agent's: its lead, and its worktree and branch, which give any thread its Diff tab and Create PR. */
async function follow(project: CompareProject, comparison: Of): Promise<void> {
  const record = keptRecord(project, comparison);
  if (!record || !project.threads) return;
  const worktree = String(record.cwd);
  const branch = checkoutOf(worktree)?.branch;
  await project.threads.client.update(comparison.thread, { leadSession: String(record.address), ...(branch ? { worktree, branch } : {}) });
  if (!branch) return;
  followed.add(comparison.thread);
  await project.threads.refresh();
}

/** Repairs a kept comparison whose thread has no branch: the store was down at the choice, or the choice is older than this step. */
export async function followKept(project: CompareProject, comparison: Of): Promise<void> {
  const row = comparison.kept && project.threads?.list().find((item) => item.id === comparison.thread);
  if (row && !row.branch && !followed.has(row.id) && checkoutOf(String(keptRecord(project, comparison)?.cwd))?.branch) await follow(project, comparison).catch(() => undefined);
}

/** How many files of the kept agent no commit holds, so no pull request of its branch would. */
export async function uncommittedOf(project: CompareProject, comparison: Of, env: NodeJS.ProcessEnv): Promise<number> {
  const record = keptRecord(project, comparison);
  if (!record) return 0;
  if (record.place === "openshell") return (record.saved as { files?: number } | undefined)?.files ?? 0;
  const status = await runTool("git", ["-C", String(record.cwd), "status", "--porcelain"], { env }).catch(() => null);
  return status?.code === 0 ? status.stdout.split("\n").filter(Boolean).length : 0;
}

/** Keeps attempt n and closes the rest; again with the same n it closes what is still open. */
export async function keepAttempt(project: CompareProject, comparison: ComparisonView, n: unknown, { env, now, runner }: Pick<StartDeps, "env" | "now" | "runner">): Promise<void> {
  const { thread, attempts } = comparison;
  const picked = attempts.find((attempt) => attempt.n === n);
  if (!picked) return refuse(400, "Pick one of the agents that were compared");
  const open = attempts.filter((attempt) => attempt.n !== n && attempt.open);
  changeComparison(project.cfg, thread, (saved) => {
    const kept = saved.kept && attempts.find((attempt) => attempt.n === saved.kept?.n);
    if (kept && (kept !== picked || !open.length)) refuse(409, `You already kept ${kept.name}`);
    if (!kept && picked.phase !== "finished") refuse(409, `${picked.name} did not finish, so there is nothing to keep`);
    saved.kept ??= { n: picked.n, at: now() };
    if (saved.review && saved.review.state !== "done") Object.assign(saved.review, { state: "done", reason: `You kept ${picked.name} before the reviewer answered` });
  });
  // The thread goes on as the kept agent's, before its first lead may close.
  await follow(project, { thread, kept: { n: picked.n, at: now() } }).catch(() => undefined);
  const reviewer = attemptRecord(listOwned(project.cfg), { of: thread, n: REVIEWER });
  const closing = [...open.map((attempt) => ({ n: attempt.n, session: attempt.session ?? "" })), ...(reviewer && reviewer.status !== "ended" ? [{ n: REVIEWER, session: String(reviewer.address) }] : [])];
  const results = await Promise.all(closing.map(async (item) => {
    const result = await runner({ socket: runnerSocket(env) }).close(item.session).catch((error: Error) => ({ status: 503, body: { error: `The session runner did not answer: ${error.message}` } }));
    return { n: item.n, reason: result.status === 200 ? "" : String(result.body?.error || "The runner refused to close it") };
  }));
  const failed: Kept["failed"] = results.filter((item) => item.reason && item.n !== REVIEWER);
  changeComparison(project.cfg, thread, (saved) => { if (saved.kept) saved.kept.failed = failed; });
}

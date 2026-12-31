// Keeping one attempt: the choice is stored first and once, then the other sessions close through the runner's own close, which
// saves their work. Branches and saved work are not touched.
import { attemptRecord, changeComparison } from "../../lib/comparison.ts";
import { runnerSocket } from "../../lib/runner-request.ts";
import { listOwned } from "../../lib/sessions/registry.ts";
import { REVIEWER, type ComparisonView, type Kept } from "../lib/compare.ts";
import { refuse, type CompareProject, type StartDeps } from "./compare-start.ts";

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
  if (picked.session) await project.threads?.client.update(thread, { leadSession: picked.session }).catch(() => undefined);
  const reviewer = attemptRecord(listOwned(project.cfg), { of: thread, n: REVIEWER });
  const closing = [...open.map((attempt) => ({ n: attempt.n, session: attempt.session ?? "" })), ...(reviewer && reviewer.status !== "ended" ? [{ n: REVIEWER, session: String(reviewer.address) }] : [])];
  const results = await Promise.all(closing.map(async (item) => {
    const result = await runner({ socket: runnerSocket(env) }).close(item.session).catch((error: Error) => ({ status: 503, body: { error: `The session runner did not answer: ${error.message}` } }));
    return { n: item.n, reason: result.status === 200 ? "" : String(result.body?.error || "The runner refused to close it") };
  }));
  const failed: Kept["failed"] = results.filter((item) => item.reason && item.n !== REVIEWER);
  changeComparison(project.cfg, thread, (saved) => { if (saved.kept) saved.kept.failed = failed; });
}

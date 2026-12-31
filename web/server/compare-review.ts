// One reviewer session per opened comparison: it reads the task and the diffs without names, in a sandbox of its own, and its
// last message is validated here (lib/attempt-review.ts). Its state is on the comparison's record, so a restart picks it up.
import { randomInt } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acpAgent } from "../../lib/acp-agents.ts";
import { blindText, LETTERS, parseReview, REVIEW_DIR, reviewPrompt, taskFile } from "../../lib/attempt-review.ts";
import type { Attempt } from "../../lib/attempts.ts";
import { runWords } from "../../lib/run-names.ts";
import { changeComparison, readComparison } from "../../lib/comparison.ts";
import { runnerSocket } from "../../lib/runner-request.ts";
import { must, runTool } from "../../lib/sandbox.ts";
import { listOwned } from "../../lib/sessions/registry.ts";
import { REVIEWER, type ComparisonView, type ReviewView, type StoredReview } from "../lib/compare.ts";
import type { CompareProject, StartDeps } from "./compare-start.ts";
import type { ReadWork, WorkReader } from "./compare-work.ts";

type Deps = Pick<StartDeps, "env" | "now" | "runner"> & { rootOf: (project: CompareProject) => string; work: WorkReader; reviewPollMs?: number };
type Owned = ReturnType<typeof listOwned>[number];

const START_TIMEOUT_MS = 5 * 60_000;
const LIMIT_MS = 15 * 60_000;
const POLL_MS = 3_000;
const DIFF_MAX = 1024 * 1024;
const NEUTRAL = { GIT_AUTHOR_NAME: "temmo", GIT_AUTHOR_EMAIL: "temmo@localhost", GIT_COMMITTER_NAME: "temmo", GIT_COMMITTER_EMAIL: "temmo@localhost" };

/** The attempts in random order. */
function shuffled(ns: number[]): number[] {
  const rest = [...ns];
  return ns.map(() => rest.splice(randomInt(rest.length), 1)[0]);
}

/** True when an attempt that got a follow-up has other work than this review read. Failed reads count as no change. */
function reworked({ followUps }: ComparisonView, { order, commits }: StoredReview, read: ReadWork[]): boolean {
  const before = new Map([...order].sort((a, b) => a - b).map((n, index) => [n, commits[index]]));
  return read.every((item) => !item.error) && read.some(({ n, commit }) => before.get(n) !== commit && followUps?.some((item) => item.to.some((to) => to.n === n)));
}

/** A commit over base that adds the files under REVIEW_DIR; no branch and no worktree of the project changes. */
async function commitFiles(root: string, base: string, files: Map<string, string>, env: NodeJS.ProcessEnv): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "temmo-review-"));
  const git = async (args: string[], stdin?: string) => {
    const options = { env: { ...env, ...NEUTRAL, GIT_INDEX_FILE: join(dir, "index") }, timeoutMs: 60_000 };
    const out = stdin === undefined ? await must("git", ["-C", root, ...args], { ...options, what: `git ${args[0]}`, errorPrefix: "" }) : await runTool("git", ["-C", root, ...args], { ...options, stdin });
    if (out.code !== 0) throw new Error(`git ${args[0]} failed: ${out.stderr.trim()}`);
    return out.stdout.trim();
  };
  try {
    await git(["read-tree", base]);
    for (const [name, text] of files) await git(["update-index", "--add", "--cacheinfo", `100644,${await git(["hash-object", "-w", "--stdin"], text)},${REVIEW_DIR}/${name}`]);
    return await git(["commit-tree", await git(["write-tree"]), "-p", base, "-m", "The changes to review"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export function createReviews({ env, now, runner, rootOf, work, reviewPollMs = POLL_MS }: Deps) {
  // Reviews this process starts or watches, by thread.
  const busy = new Set<string>();
  // Their ends: a review is done before its session is closed.
  const ends = new Map<string, Promise<void>>();
  const client = (timeoutMs?: number) => runner({ socket: runnerSocket(env), ...(timeoutMs ? { timeoutMs } : {}) });
  const log = (thread: string, error: unknown) => console.error(`temmo compare: review of ${thread}: ${(error as Error).message}`);

  const change = (project: CompareProject, thread: string, fields: Partial<StoredReview>) => changeComparison(project.cfg, thread, (saved) => {
    // A review that ended meanwhile keeps its end.
    if (saved.review && saved.review.state !== "done") Object.assign(saved.review, fields);
  });

  /** The reviewer's session, also when it opened after a wait in the start queue. */
  function recordOf(project: CompareProject, thread: string, { session, past }: StoredReview): Owned | undefined {
    return listOwned(project.cfg).find((item) => {
      const attempt = item.attempt as Attempt | undefined;
      return session ? item.address === session : attempt?.of === thread && attempt.n === REVIEWER && !past.includes(String(item.address));
    });
  }

  /** What ended the review, or null while it goes on. */
  function outcome(record: Owned | undefined, review: StoredReview, nameOf: (n: number) => string): Partial<StoredReview> | null {
    const report = record?.lastReport as { outcome: string; text: string } | undefined;
    if (record && record.status !== "running" && report) {
      if (report.outcome !== "success") return { reason: `The reviewer stopped: ${report.text || report.outcome}` };
      try { return { result: parseReview(report.text, review.order, nameOf) }; } catch (error) { return { reason: (error as Error).message }; }
    }
    if (record?.status === "ended") return { reason: "The reviewer ended before it answered" };
    if (now() - review.at > LIMIT_MS) return { reason: "The reviewer took longer than 15 minutes" };
    return record || review.state === "running" ? null : { reason: "Temmo restarted while the reviewer was starting" };
  }

  /** Takes a finished reviewer's answer and closes its session; true once the review is done. */
  async function settle(project: CompareProject, thread: string): Promise<boolean> {
    const stored = readComparison(project.cfg, thread);
    const review = stored?.review;
    if (!stored || !review) return true;
    const record = recordOf(project, thread, review);
    if (review.state !== "done") {
      const end = outcome(record, review, (n) => stored.attempts.find((row) => row.n === n)?.name ?? "the other one");
      if (!end) return false;
      change(project, thread, { ...end, state: "done", ...(record ? { session: String(record.address) } : {}) });
    }
    if (!record && review.queueId) await client().cancelQueued(review.queueId).catch((error: Error) => log(thread, error));
    // Its sandbox counts toward the limit, so the session goes as soon as it has answered.
    if (record && record.status !== "ended") await client().close(String(record.address)).catch((error: Error) => log(thread, error));
    return true;
  }

  async function watch(project: CompareProject, thread: string): Promise<void> {
    while (!(await settle(project, thread))) await new Promise((next) => setTimeout(next, reviewPollMs));
  }

  async function start(project: CompareProject, comparison: ComparisonView, read: ReadWork[], order: number[]): Promise<void> {
    const { thread, base, prompt, followUps } = comparison;
    const lead = comparison.attempts.find((row) => row.n === read[0].n);
    const own = runWords(comparison.attempts, (harness) => acpAgent(harness, env)?.label);
    const files = new Map([["task.md", taskFile(prompt, followUps, order, own)], ...order.map((n, index): [string, string] => [`${LETTERS[index]}.diff`, blindText(read.find((item) => item.n === n)?.diff ?? "", own)])]);
    const from = await commitFiles(rootOf(project), base, files, env);
    const branch = `compare/${thread.slice(3, 11)}-review-${now().toString(36)}`;
    const result = await client(START_TIMEOUT_MS).start({
      project: comparison.project, harness: lead?.harness, prompt: reviewPrompt(LETTERS.slice(0, order.length)), place: "openshell", base: from, branch,
      attempt: { of: thread, n: REVIEWER }, system: false, ...(lead?.model ? { model: lead.model } : {}),
    });
    const body = (result.body ?? {}) as { session?: string; queueId?: string; error?: string };
    if (![201, 202].includes(result.status ?? 0)) throw new Error(body.error || "The runner refused the start");
    change(project, thread, { state: "running", ...(body.session ? { session: body.session } : {}), ...(body.queueId ? { queueId: body.queueId } : {}) });
  }

  /** Starts the review of the finished attempts when there is none yet, when a follow-up changed what the last one read, or anew when `again`. */
  async function open(project: CompareProject, comparison: ComparisonView, again: boolean): Promise<void> {
    const { thread } = comparison;
    const finished = comparison.attempts.filter((attempt) => attempt.phase === "finished");
    if (finished.length < 2 || comparison.kept) return;
    const held = readComparison(project.cfg, thread)?.review;
    if (held && held.state !== "done") return;
    // The last reviewer's sandbox counts toward the limit, so the next one waits until it is gone.
    if (held) await ends.get(thread);
    if (busy.has(thread)) return;
    busy.add(thread);
    try {
      const read = await work(project, comparison, finished.map((attempt) => attempt.n));
      if (held && !again && !reworked(comparison, held, read)) { busy.delete(thread); return; }
      const order = shuffled(read.map((item) => item.n));
      const unread = read.find((item) => item.error);
      const reason = finished.some((attempt) => attempt.place !== "sandbox") ? "The reviewer runs only in a sandbox, and these agents ran without one"
        : unread ? `The changes could not be read: ${unread.error}`
        : read.some((item) => item.diff.length > DIFF_MAX) ? "A change is too large to review" : "";
      const past = [...(held?.past ?? []), ...(held?.session ? [held.session] : [])];
      const review: StoredReview = { state: reason ? "done" : "starting", at: now(), order, commits: read.map((item) => item.commit), past, ...(reason ? { reason } : {}), ...(held && !again ? { again: true } : {}) };
      changeComparison(project.cfg, thread, (saved) => { if (!saved.kept) saved.review = review; });
      if (reason || readComparison(project.cfg, thread)?.kept) { busy.delete(thread); return; }
      ends.set(thread, start(project, comparison, read, order).catch((error: Error) => { change(project, thread, { state: "done", reason: error.message }); })
        .then(() => watch(project, thread)).catch((error: Error) => log(thread, error)).finally(() => { busy.delete(thread); ends.delete(thread); }));
    } catch (error) { busy.delete(thread); throw error; }
  }

  return {
    open,
    /** The attempts a reviewer answered about and whose commit is still the one it read. */
    reviewed: async (project: CompareProject, comparison: ComparisonView): Promise<number[]> => {
      const review = readComparison(project.cfg, comparison.thread)?.review;
      if (review?.state !== "done" || !review.result) return [];
      const read = new Map([...review.order].sort((a, b) => a - b).map((n, index) => [n, review.commits[index]]));
      return (await work(project, comparison, [...read.keys()])).filter((item) => !item.error && item.commit === read.get(item.n)).map((item) => item.n);
    },
    /** The review as stored, after taking an answer that came while no server watched. Null when none was asked for. */
    view: async (project: CompareProject, comparison: ComparisonView): Promise<ReviewView | null> => {
      const { thread } = comparison;
      if (!busy.has(thread)) await settle(project, thread);
      const review = readComparison(project.cfg, thread)?.review;
      if (!review) return null;
      const read = await work(project, comparison, comparison.attempts.filter((attempt) => attempt.phase === "finished").map((attempt) => attempt.n));
      const { state, at, result, reason, again } = review;
      const older = state === "done" && JSON.stringify(read.map((item) => item.commit)) !== JSON.stringify(review.commits);
      return { state, at, ...(result ? { result } : {}), ...(reason ? { reason } : {}), ...(older ? { older } : {}), ...(again ? { again } : {}) };
    },
  };
}

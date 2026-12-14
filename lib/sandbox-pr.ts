// request_pr for a runner-owned session: the runner, which holds the host worktree and GitHub credentials, copies the
// sandbox's commits to the session's branch, pushes that branch and opens or updates its PR with gh. The sandbox never
// gets a remote or a token. The request and its answer ride the bus like fetch_origin (lib/fetch-origin.ts); a session
// no runner owns, or a runner that never answers, gets the operator's Create PR card instead (lib/pr-card.ts).
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { encodeEnvelope, parseWireEnvelope } from "./agui.ts";
import { broadcastTopic } from "./config.ts";
import { BRANCH, LandRefused, execRun, requestLand, type LandRun } from "./land.ts";
import { pollCached, publish, type Cfg } from "./messaging.ts";
import { requestPr } from "./pr-card.ts";
import { onHost } from "./run-terminal.ts";
import { busTaskCall } from "./task-route.ts";
import { recordOwnerProgress } from "./tasks.ts";
import { writeVerifyRecord, type VerifyRecord } from "./verify-record.ts";

/** Branches request_pr never pushes: the operator lands them. */
export const PROTECTED_BRANCHES = new Set(["main", "master", "HEAD"]);
export const PR_NOTE_MAX = 500;
/** request_pr's summary: what changed, why, the risk and how it was verified. It opens the PR body. */
export const PR_SUMMARY_MAX = 300;
/** The PR body is the summary, a blank line, then the note. */
export const PR_BODY_MAX = PR_SUMMARY_MAX + 2 + PR_NOTE_MAX;
/** How long the agent waits for the runner to take the request before it falls back to the operator card. */
export const PR_ACK_SECONDS = 10;
export const PR_WAIT_SECONDS = 180;

/** The line every OpenShell session's first prompt (and the prompt after a pad restart) carries. */
export const SANDBOX_GIT_NOTE = "\n\n[temmo] This sandbox has no git remote: commit your work; use fetch_origin to rebase on origin/main; call request_pr with your test proof to push your branch and open its PR.";

export type PrRequestReason = "accepted" | "done" | "failed" | "not-owned";
export type PrRequestResult = { id: string; status: "done" | "failed" | "pending" | "card"; url?: string; created?: boolean; branch?: string; why?: string; previous?: string; supersedes?: string; verify?: VerifyRecord };
type Answer = { reason: PrRequestReason; url?: string; created?: boolean; branch?: string; why?: string; previous?: string; supersedes?: string; verify?: VerifyRecord };

/** Publish the request and return its id; the runner owning the session answers with pr-request-end. */
export async function publishPrRequest(cfg: Cfg, note: string): Promise<string> {
  if (!cfg.session) throw new Error("request_pr needs the session label");
  const id = randomBytes(6).toString("hex");
  await publish(cfg, broadcastTopic(cfg.project), encodeEnvelope("pr-request", {
    from: cfg.peer, session: cfg.session, id, note: String(note).slice(0, PR_BODY_MAX), ts: new Date().toISOString(),
  }, cfg.wire), { title: "PR request" });
  return id;
}

/** The runner's answer: accepted at once, then done with the URL or failed with the reason; not-owned sends the agent to the card. */
export function prRequestEnd(cfg: { peer: string; wire: string }, id: string, answer: Answer): string {
  return encodeEnvelope("pr-request-end", { from: cfg.peer, id, ...answer, ts: new Date().toISOString() }, cfg.wire);
}

// Polls the topic for answers to id until one passes accept or the deadline; null on the deadline.
async function nextAnswer(cfg: Cfg, id: string, cursor: { at: string }, until: number, accept: (a: Answer) => boolean, signal?: AbortSignal): Promise<Answer | null> {
  const topic = broadcastTopic(cfg.project);
  for (;;) {
    for (const event of await pollCached(cfg, topic, cursor.at, signal).catch(() => [])) {
      cursor.at = event.id;
      const e = parseWireEnvelope(event.message);
      if (e?.kind !== "pr-request-end" || e.id !== id) continue;
      const answer: Answer = {
        reason: (["accepted", "done", "failed", "not-owned"].includes(e.reason as string) ? e.reason : "failed") as PrRequestReason,
        ...(typeof e.url === "string" ? { url: e.url } : {}),
        ...(typeof e.created === "boolean" ? { created: e.created } : {}),
        ...(typeof e.branch === "string" ? { branch: e.branch } : {}),
        ...(typeof e.why === "string" ? { why: e.why } : {}),
        ...(typeof e.previous === "string" ? { previous: e.previous } : {}),
        ...(typeof e.supersedes === "string" ? { supersedes: e.supersedes } : {}),
        ...(e.verify && typeof e.verify === "object" ? { verify: e.verify as VerifyRecord } : {}),
      };
      if (accept(answer)) return answer;
    }
    if (Date.now() >= until || signal?.aborted) return null;
    await delay(400, undefined, { signal }).catch(() => undefined);
  }
}

/**
 * request_pr from an agent. A runner-owned session (owned) asks its runner to push and open the PR and waits for the URL;
 * anything else, a runner that says it does not own the session, or one that never answers, posts the operator card.
 */
export async function requestSessionPr(cfg: Cfg, note: string, { harness = "", owned = false, ackSeconds = PR_ACK_SECONDS, seconds = PR_WAIT_SECONDS, signal }: {
  harness?: string; owned?: boolean; ackSeconds?: number; seconds?: number; signal?: AbortSignal;
} = {}): Promise<PrRequestResult> {
  const card = async (why: string): Promise<PrRequestResult> => ({ id: await requestPr(cfg, note, harness), status: "card", why });
  if (!owned) return card("not a runner-owned session: the operator opens the PR from the Create PR card");
  const cursor = { at: String(Math.floor(Date.now() / 1000) - 1) };
  const id = await publishPrRequest(cfg, note);
  const first = await nextAnswer(cfg, id, cursor, Date.now() + ackSeconds * 1000, () => true, signal);
  if (!first) return card("no runner answered: the operator opens the PR from the Create PR card");
  if (first.reason === "not-owned") return card(first.why || "the runner does not own this session");
  const end = first.reason === "accepted" ? await nextAnswer(cfg, id, cursor, Date.now() + seconds * 1000, (a) => a.reason !== "accepted", signal) : first;
  if (!end) return { id, status: "pending", why: "the runner is still pushing; its PR link will be posted to the channel" };
  const { reason, ...rest } = end;
  return { id, status: reason === "done" ? "done" : "failed", ...rest };
}

/** The summary request_pr requires; a missing, blank or over-long one is refused, naming the field. */
export function summaryProblem(summary: unknown): string | null {
  if (typeof summary !== "string" || !summary.trim()) return "request_pr needs summary: say what changed, why, the risk, and how it was verified";
  if ([...summary.trim()].length > PR_SUMMARY_MAX) return `request_pr summary is over ${PR_SUMMARY_MAX} characters; shorten it`;
  return null;
}

/** The PR body: the summary first, then the note (the test proof and risk notes). */
export function prBody(summary: string, note: unknown = ""): string {
  return [summary.trim(), String(note ?? "").trim()].filter(Boolean).join("\n\n").slice(0, PR_BODY_MAX);
}

/**
 * request_pr: refuses without a summary, records the summary as progress on the session's building task (best effort: a
 * task store fault becomes a note, never a refused PR), then opens or updates the PR with the summary first in its body.
 */
export async function requestPullRequest(cfg: Cfg, args: { summary?: unknown; note?: unknown; seconds?: number }, { harness = "", owned = false, env = process.env, ackSeconds, signal }: {
  harness?: string; owned?: boolean; env?: NodeJS.ProcessEnv; ackSeconds?: number; signal?: AbortSignal;
} = {}): Promise<PrRequestResult & { notes?: string[] }> {
  const problem = summaryProblem(args.summary);
  if (problem) throw new Error(problem);
  const summary = String(args.summary).trim();
  const notes: string[] = [];
  try {
    // A sandbox's own store path is empty; the bus records on the host store (docs/tasks.md#sandboxed-sessions).
    const recorded = onHost(env)
      ? await recordOwnerProgress(cfg, summary, env)
      : (await busTaskCall(cfg, "progress", { text: summary, session: cfg.session })).recorded;
    if (!recorded) notes.push("no building task is owned by this session; the summary went to the PR only");
  } catch (error) {
    notes.push(`task store unavailable: ${(error as Error).message}`);
  }
  const result = await requestSessionPr(cfg, prBody(summary, args.note), {
    harness, owned, signal, ...(ackSeconds !== undefined ? { ackSeconds } : {}), ...(typeof args.seconds === "number" ? { seconds: args.seconds } : {}),
  });
  if (result.previous && result.branch) notes.push(`pushed to ${result.branch}: ${result.previous} has commits this branch lacks, so it was not force-updated${result.supersedes ? `; ${result.url} supersedes ${result.supersedes}` : ""}`);
  // A failing recorded verify stays on the PR for CI to fail; the author hears why here, not from a hidden record.
  if (result.verify && !result.verify.ok) notes.push(`recorded verify did not pass (${result.verify.error ?? `exit ${result.verify.exitCode}`}): CI fails on the PR until a passing verify is recorded at its head; fix it and call request_pr again`);
  return notes.length ? { ...result, notes } : result;
}

/** A branch request_pr may push: a valid name that is not main, master or a detached HEAD. */
export function pushableBranch(branch: string): boolean {
  return BRANCH.test(branch) && !PROTECTED_BRANCHES.has(branch) && !branch.includes("..");
}

/** Refuses a branch whose newest PR merged, or whose commits are all in origin/main by patch-id: a push would open a duplicate PR. */
export async function refuseLanded(branch: string, { run, cwd }: { run: LandRun; cwd: string }): Promise<void> {
  const prs = await run("gh", ["pr", "list", "--head", branch, "--base", "main", "--state", "all", "--json", "url,state", "--limit", "1"], { cwd, encoding: "utf8" }).catch(() => null);
  let newest: { url?: string; state?: string } | undefined;
  try { newest = prs?.status === 0 ? JSON.parse(prs.stdout)[0] : undefined; } catch { newest = undefined; }
  if (newest?.state === "MERGED") throw new LandRefused(`refusing to push ${branch}: its PR ${newest.url} is already merged; start a new branch from origin/main for new work`);
  await run("git", ["fetch", "--quiet", "origin", "+refs/heads/main:refs/remotes/origin/main"], { cwd, encoding: "utf8" }).catch(() => null);
  const cherry = await run("git", ["cherry", "refs/remotes/origin/main", `refs/heads/${branch}`], { cwd, encoding: "utf8" }).catch(() => null);
  if (cherry?.status !== 0) return;
  const lines = cherry.stdout.split("\n").filter(Boolean);
  if (lines.every((line) => line.startsWith("-"))) throw new LandRefused(`refusing to push ${branch}: ${lines.length ? "its commits are already in origin/main" : "it has no commits ahead of origin/main"}; nothing new to open a PR for`);
}

export type PrState = "merged" | "closed" | "open" | "unknown";

/** The PR's state from gh; unknown when gh cannot say. */
export async function prState(url: string, { run = execRun, cwd }: { run?: LandRun; cwd?: string } = {}): Promise<PrState> {
  const view = await run("gh", ["pr", "view", url, "--json", "state"], { ...(cwd ? { cwd } : {}), encoding: "utf8" }).catch(() => null);
  try {
    const state = view?.status === 0 ? String(JSON.parse(view.stdout).state) : "";
    return state === "MERGED" ? "merged" : state === "CLOSED" ? "closed" : state === "OPEN" ? "open" : "unknown";
  } catch { return "unknown"; }
}

/** How a notice words the PR's state. */
export function prStatePhrase(state: PrState): string {
  return { merged: "was merged", closed: "was closed without merging", open: "is open", unknown: "is open (gh could not confirm)" }[state];
}

/**
 * Host side: copies the sandbox commits to the worktree (syncBack), then pushes the worktree's branch and opens its PR
 * into main, or updates the open one's body. The note is the PR body; an empty note lets gh fill it from the commits.
 */
export async function pushSessionPr({ cwd, note = "", syncBack, run = execRun }: {
  cwd: string; note?: string; syncBack?: () => Promise<void>; run?: LandRun;
}): Promise<{ url: string; created: boolean; branch: string; previous?: string; supersedes?: string; verify: VerifyRecord }> {
  const head = await run("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd, encoding: "utf8" });
  const branch = head.status === 0 ? head.stdout.trim() : "";
  if (!pushableBranch(branch)) throw new LandRefused(`refusing to push ${branch || "a worktree with no branch"}: ${PROTECTED_BRANCHES.has(branch) ? "the operator lands it" : "not a branch name request_pr pushes"}`);
  if (syncBack) await syncBack();
  await refuseLanded(branch, { run, cwd });
  const body = String(note).trim().slice(0, PR_BODY_MAX);
  const opened = await requestLand(branch, { run, cwd, newBranchOnRewrite: true, ...(body ? { description: body } : {}) });
  if (!opened.created && body) {
    const edited = await run("gh", ["pr", "edit", opened.url, "--body", body], { cwd, encoding: "utf8" });
    if (edited.status !== 0) throw new Error(`gh pr edit failed: ${(edited.stderr || "").trim().split("\n").pop() || `exit ${edited.status}`}`);
  }
  // After the body edit above, which would otherwise drop the record: the record names the head this push made.
  const verify = await writeVerifyRecord({ url: opened.url, cwd, run });
  return { ...opened, branch: opened.branch ?? branch, verify };
}

/** Records text as progress on the building task this session owns (the same store request_pr uses); no PR involved. */
export async function recordSessionProgress(cfg: Cfg, text: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  if (onHost(env)) await recordOwnerProgress(cfg, text, env);
  else await busTaskCall(cfg, "progress", { text, session: cfg.session });
}

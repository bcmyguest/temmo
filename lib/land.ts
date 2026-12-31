// Landing through GitHub PRs: list and merge green PRs, and deploy origin/main to the host checkout.
// gh and git run through an injected `run(file, argv, options)` that resolves {status, stdout, stderr}.
import { execFile, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import type { Readable } from "node:stream";
import { hostCheckout, stateDir } from "./config.ts";
import { SERVICE_ROLES, serviceName } from "./names.ts";
import { signalGroup } from "./process.ts";
import { findExecutable } from "./sessions/scope.ts";
import { writeJson } from "./store.ts";
import { writeVerifyRecord } from "./verify-record.ts";
import { reviewPacket, TITLE_MAX } from "./tasks.ts";
import type { RunResult } from "./deploy-tree.ts";
import { gateMerge, LandRefused, trackMerge, type GateOptions } from "./merge-gate.ts";
import { type Book, bookFor, type NowStore, WORK_LIMIT_MS } from "./task-now.ts";

export { LandRefused };

export const PR_FIELDS = "number,title,url,headRefName,headRefOid,additions,deletions,statusCheckRollup";
export const SERVICES = SERVICE_ROLES.map(serviceName);
const SHA = /^[0-9a-f]{40}$/;
const SHORT = 12;
const AUTO_DEPLOY_EVERY_MS = 5 * 60_000;
// A kill mid-install breaks node_modules on the host, so the cap leaves room for npm ci and the build.
export const AUTO_DEPLOY_TIMEOUT_MS = 20 * 60_000;
// oxlint-disable-next-line quality/no-known-value-widening -- looked up by a runtime check state
const CHECK_WORDS: Record<string, string> = { failure: "failing", pending: "pending", none: "missing" };

// oxlint-disable-next-line typescript/no-explicit-any -- gh prints JSON; the deploy record is JSON on disk
type Json = any;
type Env = NodeJS.ProcessEnv;
type RunOptions = { cwd?: string; env?: Env; encoding?: "utf8"; timeout?: number };
/** Runs a command to completion; tests inject a fake for git, gh, npm and systemd-run. */
export type LandRun = (file: string, argv: string[], options?: RunOptions) => Promise<RunResult>;
type DeployedField = { deployed?: string };
type RunScope = { run?: LandRun; cwd?: string };
/** An open PR into main as the UI lists it. */
export type OpenPr = { number: number; title: string; url: string; branch: string; headSha: string; additions: number; deletions: number; checks: string };
/** What deployHost reports; line is the one-line summary the CLI prints. */
export type DeployResult = { status: "deployed" | "skipped" | "failed" | "unchanged" | "deferred"; reason?: string; line?: string; built?: false; from?: string; to?: string };
type TaskBackend = {
  add: (fields: { title: string }, now: number) => Promise<{ id: string }>;
  submitReview: (id: string, packet: Json, now: number) => Promise<Json>; list?: () => Json[];
} & NowStore;
type FinishOptions = { landing?: string; proof?: string; title?: string; description?: string; run?: LandRun; cwd?: string; tasks?: TaskBackend; task?: string; by?: string; book?: Book; now?: number };
type DeployOptions = {
  run?: LandRun; hostCheckout?: string; env?: Env; ifMoved?: boolean; nodePath?: string; npm?: string[]; deployed?: string;
  build?: string[]; returning?: boolean; check?: () => Promise<string | null>; fetchRetryMs?: number;
};

export const HOST_CHECKOUT = hostCheckout();
// The UI deploy step: publishes the build and verifies the served build (deploy/build-ui.mjs).
export const UI_DEPLOY_ARGS = ["run", "build", "--", "--deploy-and-verify"];

export const BRANCH = /^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/;
export const LANDING_POLICIES = ["pr", "packet", "branch"];
const GITHUB_REMOTE = /^(https:\/\/github\.com\/|git@github\.com:)/;
const PROOF_CLIP = 400;
const PR_BODY_MAX = 60_000;

// The npm to run for a Node install: its bundled npm, else the npm on PATH.
export function npmCommand(node: string, path: string | undefined): string[] {
  const npmCli = bundledNpm(node);
  const [npm, ...npmArgs] = existsSync(npmCli) ? [node, npmCli] : [findExecutable("npm", path)];
  if (!npm) throw new Error(`npm was not found for Node at ${node}`);
  return [npm, ...npmArgs];
}

function bundledNpm(node: string): string {
  return join(dirname(node), "..", "lib", "node_modules", "npm", "bin", "npm-cli.js");
}

export function mergeNode(nodePath: string, cwd: string, env: Env): string {
  const node = realpathSync(nodePath);
  if (existsSync(bundledNpm(node))) return node;
  const mise = findExecutable("mise", env.PATH || "");
  if (!mise) return node;
  // Cursor carries Node without npm. Resolve the installation before replacing HOME.
  const result = spawnSync(mise, ["which", "node"], { cwd, env, encoding: "utf8" });
  const installed = result.stdout?.trim();
  if (result.status !== 0 || !installed || !isAbsolute(installed) || !existsSync(installed)) return node;
  const resolved = realpathSync(installed);
  return existsSync(bundledNpm(resolved)) ? resolved : node;
}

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

/** The default run: execFile resolving {status, stdout, stderr}; rejects only when the file cannot start. */
export function execRun(file: string, argv: string[], options: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    execFile(file, argv, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, ...options }, (error, stdout, stderr) => {
      if (error && typeof error.code === "string") return reject(error);
      resolve({ status: error ? (error.code as number | undefined) ?? null : 0, stdout, stderr });
    });
  });
}

// How long one git or gh call may take: minutes over a slow link, but a call that never returns must not hold the caller's
// lock forever (runner/runner.ts s.openingPr). A task shows a running verify or merge as long (lib/task-now.ts).
export const LAND_RUN_TIMEOUT_MS = WORK_LIMIT_MS;

// How long a child that ignores SIGTERM gets before the group is killed outright.
const LAND_RUN_KILL_GRACE_MS = 5_000;
const LAND_RUN_MAX_OUTPUT = 16 * 1024 * 1024;

const describeDeadline = (ms: number): string => (ms % 60_000 === 0 ? `${ms / 60_000} minutes` : `${Math.round(ms / 1000)} seconds`);

/**
 * run() for the land path: execRun with a deadline, so a stalled git push or gh call fails instead of hanging. A kill
 * reports as a failure with the reason, which request_pr passes on to the operator.
 *
 * The child runs in its own process group (detached) and the deadline signals that group, the way runStep
 * (lib/worktree-setup.ts) and schedules do: execFile's own timeout signals only the direct child, which leaves the
 * tools it started (prek's npm test, git's ssh and index-pack) running, and a child that traps SIGTERM is not stopped
 * at all. A group SIGTERM is followed by SIGKILL after killGraceMs, so the deadline is a bound whatever the
 * child does with the first signal.
 *
 * close waits for stdio to close, and a process that left the group (a daemon that called setsid) keeps the inherited
 * pipes open after everything we signalled is gone, so the promise is also settled from `exit` and from a give-up
 * after the SIGKILL, as runner/schedules.ts does. A promise left unsettled is the hang this deadline exists to stop.
 */
export function landRun(file: string, argv: string[], options: RunOptions = {}, timeoutMs: number = LAND_RUN_TIMEOUT_MS, killGraceMs: number = LAND_RUN_KILL_GRACE_MS): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, argv, { cwd: options.cwd, env: options.env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let spawnError: Error | null = null;
    let settled = false;
    let deadline: NodeJS.Timeout | undefined;
    let grace: NodeJS.Timeout | undefined;
    let giveUp: NodeJS.Timeout | undefined;
    let closeFallback: NodeJS.Timeout | undefined;
    const keep = (into: "stdout" | "stderr") => (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      if (into === "stdout") stdout = (stdout + text).slice(-LAND_RUN_MAX_OUTPUT);
      else stderr = (stderr + text).slice(-LAND_RUN_MAX_OUTPUT);
    };
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      for (const timer of [deadline, grace, giveUp, closeFallback]) clearTimeout(timer);
      // A process left running may still hold the pipes: drain them without keeping its output.
      for (const stream of [child.stdout, child.stderr]) { stream.removeListener("data", keep); stream.resume(); (stream as Readable & { unref?: () => void }).unref?.(); }
      if (timedOut) return reject(new Error(`${file} ${argv.slice(0, 2).join(" ")} did not finish within ${describeDeadline(timeoutMs)} and was stopped`));
      if (spawnError) return reject(spawnError);
      resolve({ status: code, stdout, stderr });
    };
    child.stdout?.on("data", keep("stdout"));
    child.stderr?.on("data", keep("stderr"));
    child.on("error", (error) => { spawnError = error; finish(null); });
    child.on("exit", (code) => { closeFallback = setTimeout(() => finish(code), killGraceMs); });
    child.on("close", (code) => finish(code));
    deadline = setTimeout(() => {
      timedOut = true;
      if (child.pid !== undefined) signalGroup(child.pid, "SIGTERM");
      grace = setTimeout(() => {
        if (child.pid !== undefined) signalGroup(child.pid, "SIGKILL");
        giveUp = setTimeout(() => finish(null), killGraceMs);
      }, killGraceMs);
    }, timeoutMs);
  });
}

const lastLine = (text = ""): string => text.trim().split("\n").pop() ?? "";
const logSubjects = (out = ""): string[] => out.split("\n").map((line) => line.trim()).filter(Boolean);

async function gh(run: LandRun, cwd: string, argv: string[]): Promise<string> {
  const result = await run("gh", argv, { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`gh ${argv.slice(0, 2).join(" ")} failed: ${lastLine(result.stderr) || `exit ${result.status}`}`);
  return result.stdout.trim();
}

// One check: a CheckRun has a status; a StatusContext has a state. Only SUCCESS counts as green.
export function checkOutcome(check: Json): string {
  if ("status" in check) {
    if (check.status !== "COMPLETED") return "pending";
    // A job its `if:` skipped ran nothing, as GitHub treats it: tla-tie skips its push run on every PR head.
    if (check.conclusion === "SKIPPED" || check.conclusion === "NEUTRAL") return "skipped";
    return check.conclusion === "SUCCESS" ? "success" : "failure";
  }
  if (check.state === "SUCCESS") return "success";
  return check.state === "PENDING" || check.state === "EXPECTED" ? "pending" : "failure";
}

/**
 * The newest run of each check, as GitHub counts them: an edited PR body reruns recorded-verify on the same head, and the
 * superseded red run stays in the rollup. A later rollup entry wins a tie.
 */
export function latestChecks(rollup: Json[] = []): Json[] {
  const newest = new Map<string, Json>();
  for (const [at, check] of rollup.entries()) {
    // A check with no name cannot be matched to another run of itself, so it counts on its own.
    const named = "status" in check ? check.name : check.context;
    const key = !named ? `entry\0${at}` : "status" in check ? `run\0${check.workflowName ?? ""}\0${named}` : `status\0${named}`;
    const seen = newest.get(key);
    if (!seen || String(check.startedAt ?? check.completedAt ?? "") >= String(seen.startedAt ?? seen.completedAt ?? "")) newest.set(key, check);
  }
  return [...newest.values()];
}

/** success only when the newest run of every check that ran succeeded; none when the PR reports no checks or only skipped ones. */
export function checkState(rollup: Json[] = []): string {
  const outcomes = latestChecks(rollup).map(checkOutcome).filter((outcome) => outcome !== "skipped");
  if (!outcomes.length) return "none";
  if (outcomes.includes("failure")) return "failure";
  return outcomes.includes("pending") ? "pending" : "success";
}

const toPr = (pr: Json): OpenPr => ({
  number: pr.number, title: pr.title, url: pr.url, branch: pr.headRefName, headSha: pr.headRefOid,
  additions: pr.additions, deletions: pr.deletions, checks: checkState(pr.statusCheckRollup),
});

/** Open PRs into main, each with its check state. */
export async function listOpenPrs({ run = execRun, cwd = HOST_CHECKOUT }: RunScope = {}): Promise<OpenPr[]> {
  const prs: Json[] = JSON.parse(await gh(run, cwd, ["pr", "list", "--state", "open", "--base", "main", "--limit", "50", "--json", PR_FIELDS]));
  return prs.map(toPr);
}

/**
 * Pushes branch (never main) and returns its open PR into main, creating one when none is open.
 * The PR is ready for review. Without proof or author text its title and body come from the commits (--fill);
 * proof puts the commit list and the proof in the body, and title/description let the author choose them instead.
 */
/** origin's branch has commits this one lacks: a non-fast-forward rejection, never a forced push. */
const rejectedNonFastForward = (result: { stderr?: unknown }): boolean => /\(fetch first\)|non-fast-forward/.test(String(result.stderr ?? ""));

const REWRITE_BRANCH_TRIES = 9;

/** The first `<branch>-r<n>` origin accepts without force (n from 1 to REWRITE_BRANCH_TRIES); a taken name is rejected and skipped. */
async function pushRewriteBranch(branch: string, run: LandRun, cwd: string): Promise<string> {
  for (let n = 1; n <= REWRITE_BRANCH_TRIES; n++) {
    const target = `${branch}-r${n}`;
    const pushed = await run("git", ["push", "origin", `refs/heads/${branch}:refs/heads/${target}`], { cwd, encoding: "utf8" });
    if (pushed.status === 0) return target;
    if (!rejectedNonFastForward(pushed)) throw pushFailure(target, pushed);
  }
  throw new LandRefused(`refusing to push ${branch}: ${REWRITE_BRANCH_TRIES} ${branch}-r<n> branches on origin are taken`);
}

export async function requestLand(branch: string, { run = landRun, cwd = process.cwd(), proof, title: chosen, description, newBranchOnRewrite = false }: RunScope & { proof?: string; title?: string; description?: string; newBranchOnRewrite?: boolean } = {}): Promise<{ url: string; created: boolean; branch?: string; previous?: string; supersedes?: string }> {
  if (!BRANCH.test(branch) || branch === "main") throw new LandRefused(`refusing to land ${branch}`);
  const pushed = await run("git", ["push", "origin", `refs/heads/${branch}:refs/heads/${branch}`], { cwd, encoding: "utf8" });
  let target = branch;
  if (pushed.status !== 0) {
    // request_pr only: the head goes to a new branch rather than failing; the old branch and its PR are left as they are.
    if (!newBranchOnRewrite || !rejectedNonFastForward(pushed)) throw pushFailure(branch, pushed);
    target = await pushRewriteBranch(branch, run, cwd);
  }
  const rewritten = target !== branch;
  const old = rewritten ? JSON.parse(await gh(run, cwd, ["pr", "list", "--head", branch, "--base", "main", "--state", "open", "--json", "url", "--limit", "1"])) : [];
  const moved = rewritten ? { branch: target, previous: branch, ...(old[0] ? { supersedes: old[0].url } : {}) } : {};
  const open = JSON.parse(await gh(run, cwd, ["pr", "list", "--head", target, "--base", "main", "--state", "open", "--json", "url", "--limit", "1"]));
  if (open.length) {
    if (rewritten) await closeSuperseded(branch, target, open[0].url, run, cwd);
    return { url: open[0].url, created: false, ...moved };
  }
  if (proof === undefined && chosen === undefined && description === undefined) {
    const url = lastLine(await gh(run, cwd, ["pr", "create", "--base", "main", "--head", target, "--fill"]));
    if (rewritten) await closeSuperseded(branch, target, url, run, cwd);
    return { url, created: true, ...moved };
  }
  const title = (chosen ? chosen.replace(/\s+/g, " ").trim() : lastLine(await gitOut(run, cwd, ["log", "-1", "--format=%s", `refs/heads/${branch}`]))).slice(0, TITLE_MAX);
  const commits = logSubjects(await gitOut(run, cwd, ["log", "--format=%s", `refs/remotes/origin/main..refs/heads/${branch}`]));
  const url = lastLine(await gh(run, cwd, ["pr", "create", "--base", "main", "--head", target, "--title", title, "--body", prBody({ subjects: commits, proof, description })]));
  if (rewritten) await closeSuperseded(branch, target, url, run, cwd);
  return { url, created: true, ...moved };
}

/** Closes the open PRs a rewrite branch replaces: the one on `branch` and on each lower `<branch>-r<k>`, so retries leave one PR. */
async function closeSuperseded(branch: string, target: string, url: string, run: LandRun, cwd: string): Promise<void> {
  const n = Number(target.slice(branch.length + 2));
  const heads = [branch, ...Array.from({ length: n - 1 }, (_, i) => `${branch}-r${i + 1}`)];
  for (const head of heads) {
    const prs: Json[] = JSON.parse(await gh(run, cwd, ["pr", "list", "--head", head, "--base", "main", "--state", "open", "--json", "url", "--limit", "5"]));
    for (const pr of prs) if (pr.url !== url) await gh(run, cwd, ["pr", "close", pr.url, "--comment", `Superseded by ${url}`]);
  }
}

async function gitOut(run: LandRun, cwd: string, argv: string[]): Promise<string> {
  const result = await run("git", argv, { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${argv[0]} failed: ${lastLine(result.stderr) || `exit ${result.status}`}`);
  return result.stdout;
}

/** Whether this checkout can land through GitHub: origin is on github.com and gh is signed in there. */
export async function githubReady({ run = execRun, cwd = process.cwd() }: RunScope = {}): Promise<boolean> {
  const remote = await run("git", ["remote", "get-url", "origin"], { cwd, encoding: "utf8" });
  if (remote.status !== 0 || !GITHUB_REMOTE.test(remote.stdout.trim())) return false;
  const auth = await run("gh", ["auth", "status", "--hostname", "github.com"], { cwd, encoding: "utf8" });
  return auth.status === 0;
}

// The draft PR body: the branch's commit subjects, then the session proof fenced as text.
// An author-chosen description replaces the commit list; the proof section still follows when proof was given.
function prBody({ subjects, proof, description }: { subjects: string[]; proof?: string; description?: string }): string {
  const proofSection = proof === undefined ? "" : `\n\n## Proof\n\n\`\`\`text\n${proof.trim() || "No proof supplied."}\n\`\`\`\n`;
  if (description !== undefined) return `${description.trim()}${proofSection}`.slice(0, PR_BODY_MAX);
  const commits = subjects.map((subject) => `- ${subject}`).join("\n");
  const body = `## Commits\n${commits}\n\n## Proof\n\n\`\`\`text\n${(proof ?? "").trim() || "No proof supplied."}\n\`\`\`\n`;
  return body.slice(0, PR_BODY_MAX);
}

/** Finishes branch as a draft PR ("pr"), a review packet ("packet") or a bare push ("branch"); defaults to pr when githubReady, else packet. */
export async function finishBranch(branch: string, { landing, proof = "", title: chosen, description, run = execRun, cwd = process.cwd(), tasks, task, by = "cli", book, now = Date.now() }: FinishOptions = {}): Promise<Json> {
  if (!BRANCH.test(branch) || branch === "main") throw new LandRefused(`refusing to land ${branch}`);
  if (landing !== undefined && !LANDING_POLICIES.includes(landing)) throw new LandRefused(`unknown landing policy ${landing}`);
  const git = async (...argv: string[]): Promise<string> => {
    const result = await run("git", argv, { cwd, encoding: "utf8" });
    if (result.status !== 0) throw new Error(`git ${argv.join(" ")} failed: ${lastLine(result.stderr) || `exit ${result.status}`}`);
    return result.stdout;
  };
  const push = async () => {
    const pushed = await run("git", ["push", "origin", `refs/heads/${branch}:refs/heads/${branch}`], { cwd, encoding: "utf8" });
    if (pushed.status !== 0) throw pushFailure(branch, pushed);
  };
  if (landing === "branch") {
    await push();
    return { landing: "branch", branch };
  }
  const ready = await githubReady({ run, cwd });
  if (landing === "pr" && !ready) throw new LandRefused("landing=pr needs a GitHub origin and a signed-in gh");
  if ((landing ?? (ready ? "pr" : "packet")) === "pr") {
    await push();
    const open = JSON.parse(await gh(run, cwd, ["pr", "list", "--head", branch, "--base", "main", "--state", "open", "--json", "url", "--limit", "1"]));
    let url: string = open[0]?.url;
    if (!open.length) {
      const title = (chosen ? chosen.replace(/\s+/g, " ").trim() : lastLine(await git("log", "-1", "--format=%s", `refs/heads/${branch}`))).slice(0, TITLE_MAX);
      const commits = logSubjects(await git("log", "--format=%s", `refs/remotes/origin/main..refs/heads/${branch}`));
      url = lastLine(await gh(run, cwd, ["pr", "create", "--draft", "--base", "main", "--head", branch, "--title", title, "--body", prBody({ subjects: commits, proof, description })]));
    }
    // Before the merge: the record names the head this checkout pushed, so the gate and recorded-verify see it.
    const verify = await writeVerifyRecord({ url, cwd, run, book: book ?? bookFor(tasks, { task, owner: by }, by) });
    return { landing: "pr", url, created: !open.length, verify };
  }
  const commit = lastLine(await git("rev-parse", "--verify", `refs/heads/${branch}^{commit}`));
  const remoteBase = await run("git", ["merge-base", "refs/remotes/origin/main", `refs/heads/${branch}`], { cwd, encoding: "utf8" });
  const base = remoteBase.status === 0 ? lastLine(remoteBase.stdout) : lastLine(await git("merge-base", "refs/heads/main", `refs/heads/${branch}`));
  const commits = logSubjects(await git("log", "--format=%s", `${base}..${commit}`));
  const packet = reviewPacket({
    submission: randomUUID(), commit, base, branch, criteria: commits,
    check: { code: 2, text: `not run by the host; session proof: ${proof.trim().slice(0, PROOF_CLIP).replace(/[\r\n]+/g, " | ")}` },
    numstat: await git("diff", "--numstat", `${base}..${commit}`),
    at: now,
  });
  const id = task ?? (await (tasks as TaskBackend).add({ title: `Review ${branch}: ${chosen ? chosen.replace(/\s+/g, " ").trim() : commits[0] || ""}`.trim().slice(0, TITLE_MAX) }, now)).id;
  await (tasks as TaskBackend).submitReview(id, packet, now);
  return { landing: "packet", task: id };
}

/** The hold a high-risk merge gets: blocks the task reviewed at headSha on the Merge/Hold ask and records the head in its progress. */
export function mergeHold(tasks: { update: (id: string, patch: Json) => Promise<Json> }, taskId: string, headSha: string, number: number): (question: string) => Promise<void> {
  return async (question: string) => {
    await tasks.update(taskId, {
      status: "blocked",
      ask: { text: question, by: "land", options: ["Merge", "Hold"] },
      progress: { by: "land", text: `merge held #${number} at ${headSha}: waits for the operator` },
    });
  };
}

/**
 * Where the operator stands on PR number's high-risk ask at headSha, read from its task: null when land has not held it
 * at this head (no ask, another PR, or the latest hold was for another head), else "waiting", "hold" or "merge".
 * Like merge-sweep, only the task store's answer counts, and only for the ask that the hold at this head put there.
 */
export function heldAnswer(task: Json, number: number, headSha: string): "waiting" | "hold" | "merge" | null {
  const prefix = `merge held #${number} at `;
  const held = [...(task.progress ?? [])].reverse().find((entry: Json) => String(entry.text ?? "").startsWith(prefix));
  const question = task.question;
  if (!held || !String(held.text).startsWith(`${prefix}${headSha}:`)) return null;
  if (!question || question.by !== "land" || !String(question.text ?? "").startsWith(`Merge #${number}? `) || question.at > held.at) return null;
  const answer = question.answer?.text;
  return answer === "Merge" ? "merge" : answer ? "hold" : "waiting";
}

export type MergeOptions = RunScope & GateOptions;

/** Merges PR number at headSha when every check succeeded and the harness gate allows it; --match-head-commit refuses a head pushed since the operator looked. */
export async function mergePr(number: number, headSha: string, { run = execRun, cwd = HOST_CHECKOUT, operatorMerge = false, hold, book }: MergeOptions = {}): Promise<{ merged: true; number: number }> {
  if (!Number.isInteger(number) || number < 1 || !SHA.test(headSha)) throw new LandRefused("Give the PR number and its head commit");
  const pr: Json = JSON.parse(await gh(run, cwd, ["pr", "view", String(number), "--json", "state,headRefOid,statusCheckRollup"]));
  if (pr.state !== "OPEN") throw new LandRefused(`#${number} is ${pr.state.toLowerCase()}`);
  if (pr.headRefOid !== headSha) throw new LandRefused(`#${number} moved after you looked; reload and check its checks`);
  const checks = checkState(pr.statusCheckRollup);
  if (checks !== "success") throw new LandRefused(`#${number} checks are ${CHECK_WORDS[checks]}`);
  await gateMerge(run, cwd, number, headSha, { operatorMerge, hold });
  const merge = await trackMerge(book, number, headSha, () => run("gh", ["pr", "merge", String(number), "--rebase", "--match-head-commit", headSha], { cwd, encoding: "utf8" }));
  if (merge.status !== 0) throw new Error(`gh pr merge failed: ${lastLine(merge.stderr) || `exit ${merge.status}`}`);
  return { merged: true, number };
}

/**
 * Pulls the host checkout to origin/main, then installs dependencies and runs build (default: the UI deploy step).
 * returning (back from another tree) deploys an unmoved HEAD; check runs before npm and a reason it returns skips.
 * Returns {status: "deployed" | "skipped" | "failed" | "unchanged", line}; ifMoved returns "unchanged" when the last shipped commit (else HEAD) matches origin/main.
 * deployed is the commit the last deploy shipped: with it, a HEAD that a manual pull already moved still deploys.
 */
export async function deployHost({
  run = execRun, hostCheckout = HOST_CHECKOUT, env = process.env, ifMoved = false, nodePath = process.execPath, npm, deployed,
  build = UI_DEPLOY_ARGS, returning = false, check = async () => null, fetchRetryMs = 3000,
}: DeployOptions = {}): Promise<DeployResult> {
  const git = (...argv: string[]) => run("git", argv, { cwd: hostCheckout, encoding: "utf8" });
  const revParse = async (ref: string): Promise<string> => (await git("rev-parse", ref)).stdout.trim();
  const skip = (reason: string): DeployResult => ({ status: "skipped", reason, line: `skipped: ${reason}` });
  if (ifMoved) {
    const fetchMain = () => git("fetch", "--quiet", "origin", "+refs/heads/main:refs/remotes/origin/main");
    let fetched = await fetchMain();
    // A concurrent fetch in this repo or one of its worktrees holds the ref lock for a moment; one retry clears it.
    if (fetched.status !== 0) {
      await new Promise((resolve) => setTimeout(resolve, fetchRetryMs));
      fetched = await fetchMain();
    }
    if (fetched.status !== 0) {
      const reason = `fetch origin main: ${lastLine(fetched.stderr || fetched.stdout) || `exit ${fetched.status}`}`;
      return { status: "failed", reason, line: `failed: ${reason}` };
    }
    const main = await revParse("refs/remotes/origin/main");
    if ((deployed ?? await revParse("HEAD")) === main) return { status: "unchanged", line: `unchanged: main at ${main.slice(0, SHORT)}` };
  }
  const branch = (await git("symbolic-ref", "--short", "HEAD")).stdout.trim();
  if (branch !== "main") return skip(`the host checkout is on ${branch || "no branch"}, not on main`);
  // Name the files: this skip repeats every tick until the tree is clean, and a repeated skip is published once (the
  // repeat check in lib/land-cli.ts matches the line), so "has local changes" alone left the operator with no way to
  // see what to commit or stash while the whole delivery pipeline waited.
  const local = (await git("status", "--porcelain", "--untracked-files=no")).stdout.trim();
  if (local) return skip(`the host checkout has local changes: ${local.split("\n").map((line) => line.trim()).join(", ")}`);
  const before = deployed ?? await revParse("HEAD");
  // Not git pull: it merges FETCH_HEAD, which another fetch in this checkout can rewrite mid-pull ("Cannot fast-forward to multiple branches").
  const fetched = await git("fetch", "--quiet", "--no-write-fetch-head", "origin", "+refs/heads/main:refs/remotes/origin/main");
  if (fetched.status !== 0) return skip(`git fetch origin main: ${lastLine(fetched.stderr || fetched.stdout) || `exit ${fetched.status}`}`);
  const pull = await git("merge", "--ff-only", "--quiet", "refs/remotes/origin/main");
  if (pull.status !== 0) return skip(`git merge --ff-only origin/main: ${lastLine(pull.stderr || pull.stdout) || `exit ${pull.status}`}`);
  const after = await revParse("HEAD");
  // Returning from another tree with main already built: point back without a rebuild.
  if (returning && after === deployed) return { status: "deployed", built: false, from: before, to: after, line: `deployed main ${after.slice(0, SHORT)}` };
  if (after === before && !returning) return skip(`HEAD unchanged at ${before.slice(0, SHORT)}`);
  const held = await check();
  if (held) return skip(held);
  const [npmFile, ...npmArgs] = npm ?? npmCommand(mergeNode(nodePath, hostCheckout, env), env.PATH);
  const npmRun = (argv: string[]) => run(npmFile, [...npmArgs, ...argv], { cwd: hostCheckout, env, encoding: "utf8" });
  const ci = await npmRun(["ci", "--include=dev"]);
  if (ci.status !== 0) return { status: "failed", from: before, to: after, line: `failed: npm ci --include=dev exited ${ci.status}` };
  const built = await npmRun(build);
  if (built.status !== 0) return { status: "failed", from: before, to: after, line: `failed: UI deploy exited ${built.status}` };
  return { status: "deployed", from: before, to: after, line: `deployed ${before.slice(0, SHORT)}..${after.slice(0, SHORT)}` };
}

/** Restarts services (default: bus, UI and runner) as one transient unit, so restarting the runner does not stop this command. */
export function restartServices({ run = execRun, stamp = Date.now(), services = SERVICES }: { run?: LandRun; stamp?: number; services?: string[] } = {}): Promise<RunResult> {
  return run("systemd-run", ["--user", "--collect", `--unit=temmo-restart-${stamp}`, "systemctl", "--user", "restart", ...services], { encoding: "utf8" });
}

/** Starts `temmo deploy` detached as its own transient unit and returns once systemd has started it. */
export async function startDeploy({ run = execRun, nodePath = process.execPath, hostCheckout = HOST_CHECKOUT, stamp = Date.now() }: { run?: LandRun; nodePath?: string; hostCheckout?: string; stamp?: number } = {}): Promise<RunResult> {
  const result = await run("systemd-run", ["--user", "--collect", `--unit=temmo-deploy-${stamp}`, nodePath, join(hostCheckout, "scripts/temmo.mjs"), "deploy"], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`systemd-run failed: ${lastLine(result.stderr) || `exit ${result.status}`}`);
  return result;
}

/** The runner schedule that runs `deploy --if-moved` every 5 minutes. */
export function autoDeployEntry({ nodePath = process.execPath, hostCheckout = HOST_CHECKOUT }: { nodePath?: string; hostCheckout?: string } = {}) {
  return {
    name: "auto-deploy", everyMs: AUTO_DEPLOY_EVERY_MS, cwd: hostCheckout, timeoutMs: AUTO_DEPLOY_TIMEOUT_MS, reportsOutcome: true as const,
    command: [nodePath, join(hostCheckout, "scripts/temmo.mjs"), "deploy", "--if-moved"],
  };
}

const lastDeployPath = (env: Env): string => join(stateDir(env), "deploy-last.json");

/** The last deploy result the CLI recorded, or null before any deploy or when the file holds invalid JSON. */
export function readLastDeploy(env: Env = process.env): Json {
  let text: string;
  try {
    text = readFileSync(lastDeployPath(env), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    // A crash mid-write used to break deploy --if-moved until the file was deleted; now it reads as no record.
    process.stderr.write(`temmo: deploy: ignoring ${lastDeployPath(env)}: ${(error as Error).message}\n`);
    return null;
  }
}

/** Records the last deploy result atomically, so a crash mid-write cannot leave a half-written file. */
export function writeLastDeploy(env: Env, record: Json): void {
  writeJson(lastDeployPath(env), record);
}

/**
 * The line a runner logs at boot when the last deploy asked for this restart: "auto-deploy: restarted at <sha>".
 * restartAt is when the deploy started the restart; a boot more than RESTART_NOTE_MS later is some other restart.
 */
export function restartNote(record: Json, bootAt: number): string | null {
  const at = Date.parse(record?.restartAt ?? "");
  if (record?.status !== "deployed" || !Number.isFinite(at) || bootAt < at || bootAt - at > RESTART_NOTE_MS) return null;
  return `${record.by === "auto-deploy" ? "auto-deploy" : "deploy"}: restarted at ${String(record.sha ?? record.deployed ?? "").slice(0, SHORT)}`;
}
const RESTART_NOTE_MS = 10 * 60_000;

/** What a deployed tree holds, for the operator: its commit message, then the branch and short sha; the bare ref without a message. */
export function deployName({ ref, sha, subject }: { ref: string; sha?: string; subject?: string }): string {
  return subject ? `"${subject}" (${deployPlace({ ref, sha })})` : ref;
}

/** The branch and short sha of a deployed tree; a detached checkout has only the sha. */
export function deployPlace({ ref, sha }: { ref: string; sha?: string }): string {
  const short = sha?.slice(0, SHORT);
  if (!short) return ref;
  return ref.startsWith("detached ") ? short : `${ref} ${short}`;
}

/** {deployed: ref} while a tree other than main serves the services, else {}; an unreadable record counts as main. */
export function deployedField(env: Env = process.env): DeployedField {
  let ref: unknown;
  try { ref = readLastDeploy(env)?.ref; } catch { return {}; }
  return typeof ref === "string" && ref && ref !== "main" ? { deployed: ref } : {};
}

/** The UI's adapter: the host's gh and systemd calls. */
export const hostLand = {
  list: () => listOpenPrs(),
  merge: (number: number, headSha: string, options?: MergeOptions) => mergePr(number, headSha, options),
  open: (branch: string, cwd: string, proof: string) => requestLand(branch, { cwd, proof }),
  startDeploy: () => startDeploy(),
  lastDeploy: (env?: Env) => readLastDeploy(env),
};

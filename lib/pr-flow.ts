// The phone's PR flow: open PRs into main with their linked task, approval and CI, a read-only diff, and approve-and-land.
// Approve-and-land goes through the forge provider (lib/forge.ts), so the flag, approval, risk and green checks all gate it.
// gh runs through an injected `run`, as in lib/land.ts; tests pass a fake.
import { checkState, execRun, HOST_CHECKOUT, LandRefused, PR_FIELDS, type LandRun } from "./land.ts";
import { forgeEnabled, githubForge, landPr, verdict, type ForgePr, type Landed, type Verdict } from "./forge.ts";
import type { GateOptions } from "./merge-gate.ts";
import { headApproval } from "./approval.ts";

const NO_RISK = "risk is unknown";
const NO_RISK_TEXT = "no risk is recorded for this task, so it cannot land (slice 2 follow-up: record risk)";

// oxlint-disable-next-line typescript/no-explicit-any -- gh prints JSON and the task store holds untyped records
type Json = any;
/** The fields of a task this flow reads: its build review (branch, commit, decision) and the risk the store records. */
export type TaskLike = { id: string; risk?: string; review?: Json; progress?: Json[] };
/** The reviewers trusted for a head on a branch; none by default, so only the operator's accept approves. */
export type Reviewers = (branch: string) => Set<string>;
const NO_REVIEWERS: Reviewers = () => new Set();
/** A PR's task under the approval rule, and whether that rule approves its head. */
type PrTask = { task?: TaskLike; approved: boolean };
type Scope = { run?: LandRun; cwd?: string };

/** A file whose changed lines are more than this is listed without its patch. */
export const DIFF_FOLD_LINES = 400;
const SHA = /^[0-9a-f]{40}$/;

async function gh(run: LandRun, cwd: string, argv: string[]): Promise<string> {
  const result = await run("gh", argv, { cwd, encoding: "utf8" });
  if (result.status !== 0) {
    const last = String(result.stderr ?? "").trim().split("\n").pop() ?? "";
    throw new Error(`gh ${argv.slice(0, 2).join(" ")} failed: ${last || `exit ${result.status}`}`);
  }
  return String(result.stdout).trim();
}

/** The forge gate, with a refusal for a missing risk record worded as what is missing. */
function gateOf(forge: ForgePr, enabled: boolean): Verdict {
  const decision = verdict(forge, enabled);
  if (!decision.merge && decision.reason === NO_RISK) return { merge: false, reason: NO_RISK_TEXT };
  return decision;
}

/** The task whose build review is on this branch: the one accepted at this head if any, else the first on the branch. */
function linkedTask(tasks: TaskLike[], branch: string, headSha: string): TaskLike | undefined {
  const onBranch = tasks.filter(task => task.review?.branch === branch);
  return onBranch.find(task => task.review.commit === headSha && task.review.decision?.action === "accept") ?? onBranch[0];
}

/** The task approving this head under the one approval rule (lib/approval.ts), else the linked review on its branch. */
function prTaskOf(pr: Json, tasks: TaskLike[], reviewers: Reviewers): PrTask {
  const branch = String(pr.headRefName ?? "");
  const approving = headApproval(tasks, { sha: pr.headRefOid, branch }, reviewers(branch));
  return { task: approving ?? linkedTask(tasks, pr.headRefName, pr.headRefOid), approved: Boolean(approving) };
}

/** The forge's view of one PR: approved only when the approval rule approves this exact head. */
export function forgePrOf(pr: Json, tasks: TaskLike[], reviewers: Reviewers = NO_REVIEWERS): ForgePr {
  const { task, approved } = prTaskOf(pr, tasks, reviewers);
  return { number: pr.number, headSha: pr.headRefOid, approved, risk: task?.risk, checks: pr.statusCheckRollup ?? [] };
}

/** One row of the phone list: title, branch, linked task, approval, CI state, and the gate with the reason it refuses. */
export function prRows(prs: Json[], tasks: TaskLike[], enabled: boolean, reviewers: Reviewers = NO_REVIEWERS) {
  return prs.map(pr => {
    const forge = forgePrOf(pr, tasks, reviewers);
    const { task } = prTaskOf(pr, tasks, reviewers);
    return {
      number: pr.number, title: pr.title, url: pr.url, branch: pr.headRefName, headSha: pr.headRefOid,
      additions: pr.additions, deletions: pr.deletions, task: task ? task.id : null,
      approved: forge.approved, checks: checkState(forge.checks),
      gate: gateOf(forge, enabled),
    };
  });
}

const LIST_FIELDS = PR_FIELDS;
const VIEW_FIELDS = "number,title,url,headRefName,headRefOid,additions,deletions,state,statusCheckRollup";

/** The open PRs into main, with the gate for each. */
export async function listFlow({ run = execRun, cwd = HOST_CHECKOUT }: Scope, tasks: TaskLike[], env: NodeJS.ProcessEnv, reviewers: Reviewers = NO_REVIEWERS) {
  const prs: Json[] = JSON.parse(await gh(run, cwd, ["pr", "list", "--state", "open", "--base", "main", "--limit", "50", "--json", LIST_FIELDS]));
  return { prs: prRows(prs, tasks, forgeEnabled(env), reviewers) };
}

/** Approve and land: re-reads the PR, refuses a head that moved, then asks the forge provider. A refused PR makes no merge call. */
export async function approveAndLand({ run = execRun, cwd = HOST_CHECKOUT }: Scope, number: number, headSha: string, tasks: TaskLike[], env: NodeJS.ProcessEnv, forgeGate: GateOptions = {}, reviewers: Reviewers = NO_REVIEWERS): Promise<Landed> {
  if (!Number.isInteger(number) || number < 1 || !SHA.test(headSha)) throw new LandRefused("Give the PR number and its head commit");
  const pr: Json = JSON.parse(await gh(run, cwd, ["pr", "view", String(number), "--json", VIEW_FIELDS]));
  if (pr.state !== "OPEN") throw new LandRefused(`#${number} is ${String(pr.state).toLowerCase()}`);
  if (pr.headRefOid !== headSha) throw new LandRefused(`#${number} moved after you looked; reload and check its checks`);
  const forge = forgePrOf(pr, tasks, reviewers);
  const gate = gateOf(forge, forgeEnabled(env));
  if (!gate.merge) throw new LandRefused(gate.reason);
  const outcome = await landPr(githubForge(run, cwd, forgeGate), forge, forgeEnabled(env));
  if (outcome.action === "refused") throw new LandRefused(outcome.reason);
  return outcome;
}

export type DiffFile = { path: string; added: number; removed: number; folded: boolean; patch?: string };

/** Splits a unified diff into files with their +/- line counts; a file over DIFF_FOLD_LINES is listed without its patch. */
export function diffFiles(text: string) {
  const sections = text.split(/(?=^diff --git )/m).filter(section => section.startsWith("diff --git "));
  const files: DiffFile[] = sections.map((section) => {
    const header = /^diff --git a\/.+ b\/(.+)$/m.exec(section);
    let added = 0;
    let removed = 0;
    for (const line of section.split("\n")) {
      if (line.startsWith("+") && !line.startsWith("+++ ")) added += 1;
      else if (line.startsWith("-") && !line.startsWith("--- ")) removed += 1;
    }
    const folded = added + removed > DIFF_FOLD_LINES;
    return { path: header ? header[1] : "", added, removed, folded, ...(folded ? {} : { patch: section }) };
  });
  return { files };
}

/** The read-only diff of one PR, as files with their changed lines. */
export async function prDiff({ run = execRun, cwd = HOST_CHECKOUT }: Scope, number: number) {
  if (!Number.isInteger(number) || number < 1) throw new LandRefused("Give the PR number");
  return diffFiles(await gh(run, cwd, ["pr", "diff", String(number)]));
}

/** The host's adapter: gh in the host checkout, with the flag read from the environment. */
export const hostPrFlow = {
  flow: (tasks: TaskLike[], env: NodeJS.ProcessEnv, reviewers?: Reviewers) => listFlow({}, tasks, env, reviewers),
  diff: (number: number) => prDiff({}, number),
  approveAndLand: (number: number, headSha: string, tasks: TaskLike[], env: NodeJS.ProcessEnv, gate?: GateOptions, reviewers?: Reviewers) => approveAndLand({}, number, headSha, tasks, env, gate, reviewers),
};

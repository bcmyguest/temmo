// The phone's PR flow: open PRs into main with their linked task, approval and CI, a read-only diff, and approve-and-land.
// Approve-and-land goes through the forge provider (lib/forge.ts), so the flag, approval, risk and green checks all gate it.
// gh runs through an injected `run`, as in lib/land.ts; tests pass a fake.
import { checkState, execRun, HOST_CHECKOUT, LandRefused, PR_FIELDS, type LandRun } from "./land.ts";
import { autoRefusals, directRefusals, forgeEnabled, githubForge, landPr, verdict, type Forge, type ForgePr, type Landed, type Verdict } from "./forge.ts";
import { mergeAsk } from "./merge-ask.ts";
import { collisionMatrixNow, type CollisionMatrix } from "./pr-collision.ts";
import type { GateOptions } from "./merge-gate.ts";
import { parseDiff, type DiffEntry } from "./diff-files.ts";
import type { MergedPrs } from "./factory-home.ts";

const NO_RISK = "risk is unknown";
const NOT_REVIEWED = "not reviewed yet, so no risk level";
const REVIEW_WITHOUT_RISK = "its review set no risk level";

// oxlint-disable-next-line typescript/no-explicit-any -- gh prints JSON and the task store holds untyped records
type Json = any;
/** The fields of a task this flow reads: its build review (branch, commit, decision), its merge question and the risk the store records. */
export type TaskLike = { id: string; status?: string; risk?: string; review?: Json; question?: Json; progress?: Json };
type Scope = { run?: LandRun; cwd?: string };
/** A project's checkout, with the tasks whose reviews can approve its PRs. */
export type PrProject = { project: string; cwd: string; tasks: TaskLike[] };
type ProjectFlow = { repo: PrRepo; prs: Json[]; compare?: () => Promise<CollisionMatrix> };
/** Why the server would refuse each of a PR's buttons; an empty list means it would act. */
export type Refusals = { auto: string[]; direct: string[] };
export type PrRepo = { project: string; repo?: string; base?: string; error?: string };

/** A file whose changed lines are more than this is listed without its patch. */
export const DIFF_FOLD_LINES = 400;
const SHA = /^[0-9a-f]{40}$/;

type RepoView = { repo: string; base: string; canMerge: boolean };
type Reads = { repos: Map<string, { at: number; view: RepoView }>; lists: Map<string, { at: number; view: RepoView; prs: Json[] }> };
const REPO_FRESH_MS = 10 * 60_000;
// What GitHub last answered for each checkout, per runner of gh.
const reads = new WeakMap<LandRun, Reads>();
const readsOf = (run: LandRun): Reads => {
  const known = reads.get(run) ?? { repos: new Map(), lists: new Map() };
  reads.set(run, known);
  return known;
};

// gh here only reads; one that hangs must not hold back a project's next PR list (web/server/factory-steps.ts).
const GH_READ_TIMEOUT_MS = 60_000;

async function gh(run: LandRun, cwd: string, argv: string[]): Promise<string> {
  const result = await run("gh", argv, { cwd, encoding: "utf8", timeout: GH_READ_TIMEOUT_MS });
  if (result.status !== 0) {
    const last = String(result.stderr ?? "").trim().split("\n").pop() ?? "";
    throw new Error(`gh ${argv.slice(0, 2).join(" ")} failed: ${last || `exit ${result.status}`}`);
  }
  return String(result.stdout).trim();
}

/** A missing risk record, worded as what is missing: the review, or the level in it. */
const worded = (reason: string, reviewed: boolean) => reason !== NO_RISK ? reason : reviewed ? REVIEW_WITHOUT_RISK : NOT_REVIEWED;

/** The forge gate, with its refusal worded for the operator. */
function gateOf(forge: ForgePr, enabled: boolean): Verdict {
  const decision = verdict(forge, enabled);
  return decision.merge ? decision : { merge: false, reason: worded(decision.reason, forge.approved) };
}

/** Every reason each button would be refused. A direct merge exists only with auto-merge off; with it on, the gate decides both. */
function refusalsOf(forge: ForgePr, enabled: boolean): Refusals {
  const auto = autoRefusals(forge, enabled).map(reason => worded(reason, forge.approved));
  return { auto, direct: enabled ? auto : directRefusals(forge) };
}

/** The task whose build review is on this branch: the one accepted at this head if any, else the first on the branch. */
function linkedTask(tasks: TaskLike[], branch: string, headSha: string): TaskLike | undefined {
  const onBranch = tasks.filter(task => task.review?.branch === branch);
  return onBranch.find(task => task.review.commit === headSha && task.review.decision?.action === "accept") ?? onBranch[0];
}

/** The task whose Merge question in Decisions is about this PR at this head. */
const askingTask = (tasks: TaskLike[], pr: Json) => tasks.find(task => task.status !== "done" && mergeAsk(task, pr.number, pr.headRefOid));

/** The forge's view of one PR: approved only when the linked review accepted this exact head, or the factory approved it and asked to merge it. */
export function forgePrOf(pr: Json, tasks: TaskLike[]): ForgePr {
  const task = linkedTask(tasks, pr.headRefName, pr.headRefOid), asking = askingTask(tasks, pr);
  const accepted = Boolean(task && task.review.commit === pr.headRefOid && task.review.decision?.action === "accept");
  const answer = asking && mergeAsk(asking, pr.number, pr.headRefOid);
  // After the answer Merge, only an accepted review lets this page merge too; the sweep merges the rest.
  const ask = answer && !(answer === "merge" && accepted) ? answer : undefined;
  return { number: pr.number, headSha: pr.headRefOid, approved: accepted || Boolean(asking), ...(ask ? { ask } : {}), risk: (task ?? asking)?.risk, checks: pr.statusCheckRollup ?? [] };
}

/** One row of the phone list: title, branch, linked task, approval, CI state, and the gate with the reason it refuses. */
export function prRows(prs: Json[], tasks: TaskLike[], enabled: boolean) {
  return prs.map(pr => {
    const forge = forgePrOf(pr, tasks);
    const task = linkedTask(tasks, pr.headRefName, pr.headRefOid) ?? askingTask(tasks, pr);
    return {
      number: pr.number, title: pr.title, url: pr.url, branch: pr.headRefName, headSha: pr.headRefOid,
      additions: pr.additions, deletions: pr.deletions, task: task ? task.id : null,
      approved: forge.approved, ...(forge.ask ? { ask: forge.ask } : {}), checks: checkState(forge.checks),
      gate: gateOf(forge, enabled), refusals: refusalsOf(forge, enabled),
    };
  });
}

const VIEW_FIELDS = "number,title,url,headRefName,headRefOid,additions,deletions,state,statusCheckRollup";

const readPrs = async (run: LandRun, cwd: string, base: string): Promise<Json[]> =>
  JSON.parse(await gh(run, cwd, ["pr", "list", "--state", "open", "--base", base, "--limit", "50", "--json", PR_FIELDS]));

/** The open PRs into the base branch, with the gate for each and the pairwise collision matrix as far as git has worked it out. */
export async function listFlow({ run = execRun, cwd = HOST_CHECKOUT, base = "main" }: Scope & { base?: string }, tasks: TaskLike[], env: NodeJS.ProcessEnv) {
  const prs = await readPrs(run, cwd, base);
  return { prs: prRows(prs, tasks, forgeEnabled(env)), collisions: await collisionsOf({ run, cwd, base }, prs) };
}

async function collisionsOf({ run, cwd, base }: Required<Scope> & { base: string }, prs: Json[]): Promise<CollisionMatrix> {
  const heads = prs.map(pr => ({ number: pr.number, headSha: pr.headRefOid }));
  // The matrix compares heads against origin/main only.
  if (heads.length >= 2 && base === "main") return collisionMatrixNow({ run, cwd }, heads);
  return { pairs: [], mergeOrder: heads.length === 1 ? [heads[0].number] : heads.length ? null : [] };
}

/** The GitHub repository behind a checkout, and the branch its PRs merge into; asked again after REPO_FRESH_MS. */
async function repoOf(run: LandRun, cwd: string): Promise<RepoView> {
  const known = readsOf(run), last = known.repos.get(cwd);
  if (last && Date.now() - last.at < REPO_FRESH_MS) return last.view;
  const view: Json = JSON.parse(await gh(run, cwd, ["repo", "view", "--json", "nameWithOwner,defaultBranchRef,viewerPermission"]));
  const found = { repo: view.nameWithOwner, base: view.defaultBranchRef.name, canMerge: ["ADMIN", "MAINTAIN", "WRITE"].includes(view.viewerPermission) };
  known.repos.set(cwd, { at: Date.now(), view: found });
  return found;
}

const MERGED_LIMIT = 200;
const DEPENDABOT = /^(?:app\/)?dependabot(?:\[bot\])?$/;

/** The PRs merged into the repository's default branch since `since`, one read, Dependabot's left out; `capped` when the read was full. */
export async function listMerged(cwd: string, since: number, run: LandRun = execRun): Promise<MergedPrs> {
  if (!cwd) throw new Error("the project checkout is unavailable");
  const { base } = await repoOf(run, cwd);
  const day = new Date(since).toISOString().slice(0, 10);
  const rows: Json[] = JSON.parse(await gh(run, cwd, ["pr", "list", "--state", "merged", "--base", base, "--search", `merged:>=${day}`, "--limit", String(MERGED_LIMIT), "--json", "number,title,mergedAt,author"]));
  const prs = rows.filter(row => !DEPENDABOT.test(String(row.author?.login ?? ""))).map(row => ({ number: row.number, title: String(row.title), at: Date.parse(row.mergedAt) }));
  return { prs, capped: rows.length >= MERGED_LIMIT };
}

/** gh's answers for a folder with no GitHub repository behind it. */
const NO_REPO = /not a git repository|no git remotes|none of the git remotes/i;

/**
 * The open PRs of each project's repository. One that cannot be listed carries its error, so it never reads as empty.
 * mergeable leaves out folders with no GitHub repository and repositories this account cannot merge into.
 * held asks GitHub nothing: it gives the lists last read, with the time of the oldest in asOf, and leaves out projects never read.
 */
export async function listProjects({ run = execRun, mergeable = false, held = false }: { run?: LandRun; mergeable?: boolean; held?: boolean }, projects: PrProject[], env: NodeJS.ProcessEnv) {
  const { lists } = readsOf(run);
  let asOf = Infinity;
  const all = await Promise.all(projects.map(async ({ project, cwd, tasks }): Promise<ProjectFlow | null> => {
    try {
      const last = lists.get(cwd);
      if (held && !last) return null;
      if (!cwd) throw new Error("the project checkout is unavailable");
      const view = held && last ? last.view : await repoOf(run, cwd);
      const { repo, base, canMerge } = view;
      if (mergeable && !canMerge) return null;
      const at = Date.now();
      const read = held && last ? last : { at, view, prs: await readPrs(run, cwd, base) };
      if (!((lists.get(cwd)?.at ?? 0) > read.at)) lists.set(cwd, read);
      asOf = Math.min(asOf, read.at);
      return { repo: { project, repo, base }, prs: prRows(read.prs, tasks, forgeEnabled(env)).map(pr => ({ ...pr, project, repo })), compare: () => collisionsOf({ run, cwd, base }, read.prs) };
    } catch (error) {
      const message = (error as Error).message;
      if (mergeable && NO_REPO.test(message)) return null;
      return { repo: { project, error: message }, prs: [] };
    }
  }));
  const listed = all.filter(entry => entry !== null);
  // PR numbers repeat across repositories, so only a single repository gets a matrix, and git compares nothing for more.
  const collisions = listed.length === 1 ? await listed[0].compare?.() : undefined;
  return { ...(held && listed.length ? { asOf } : {}), repos: listed.map(entry => entry.repo), prs: listed.flatMap(entry => entry.prs), ...(collisions ? { collisions } : {}) };
}

/** Approve and land: re-reads the PR, refuses a head that moved, then asks the forge provider. A refused PR makes no merge call. */
export async function approveAndLand({ run = execRun, cwd = HOST_CHECKOUT }: Scope, number: number, headSha: string, tasks: TaskLike[], env: NodeJS.ProcessEnv, forgeGate: GateOptions = {}, direct = false): Promise<Landed> {
  if (!Number.isInteger(number) || number < 1 || !SHA.test(headSha)) throw new LandRefused("Give the PR number and its head commit");
  const pr: Json = JSON.parse(await gh(run, cwd, ["pr", "view", String(number), "--json", VIEW_FIELDS]));
  if (pr.state !== "OPEN") throw new LandRefused(`#${number} is ${String(pr.state).toLowerCase()}`);
  if (pr.headRefOid !== headSha) throw new LandRefused(`#${number} moved after you looked; reload and check its checks`);
  const forge = forgePrOf(pr, tasks);
  const gate = gateOf(forge, forgeEnabled(env));
  // With auto-merge off an operator click still lands: `direct` merges now, pinned to the head that was read. Approval
  // and green checks are still required, because those make the merge safe, not the flag that waits for them.
  const autoMergeOff = !forgeEnabled(env);
  if (!gate.merge && !(direct && autoMergeOff)) throw new LandRefused(gate.reason);
  const outcome = direct && autoMergeOff
    ? await mergeDirectly(githubForge(run, cwd, forgeGate), forge)
    : await landPr(githubForge(run, cwd, forgeGate), forge, forgeEnabled(env));
  if (outcome.action === "refused") throw new LandRefused(outcome.reason);
  return outcome;
}

/** Merges a PR now, without waiting for checks: the operator asked for it directly. Refused unless approved and green. */
async function mergeDirectly(forge: Forge, pr: ForgePr): Promise<Landed> {
  const [refusal] = directRefusals(pr);
  if (refusal) return { action: "refused", reason: refusal };
  try {
    return { action: "auto-merge", detail: await forge.mergeNow(pr) };
  } catch (error) {
    if (error instanceof LandRefused) return { action: "refused", reason: error.message };
    throw error;
  }
}

export type DiffFile = DiffEntry & { folded: boolean };

/** Splits a unified diff into files with their +/- line counts; a file over DIFF_FOLD_LINES is listed without its patch. */
export function diffFiles(text: string) {
  const files: DiffFile[] = parseDiff(text).map(({ patch, ...file }) => {
    const folded = file.added + file.removed > DIFF_FOLD_LINES;
    return { ...file, folded, ...(folded ? {} : { patch }) };
  });
  return { files };
}

/** The read-only diff of one PR, as files with their changed lines. */
export async function prDiff({ run = execRun, cwd = HOST_CHECKOUT }: Scope, number: number) {
  if (!Number.isInteger(number) || number < 1) throw new LandRefused("Give the PR number");
  return diffFiles(await gh(run, cwd, ["pr", "diff", String(number)]));
}

/** The host's adapter: gh in a project's checkout (the host checkout unless one is named), with the flag read from the environment. */
export const hostPrFlow = {
  flow: (tasks: TaskLike[], env: NodeJS.ProcessEnv) => listFlow({}, tasks, env),
  merged: (cwd: string, since: number) => listMerged(cwd, since),
  projects: (projects: PrProject[], env: NodeJS.ProcessEnv, mergeable?: boolean, held?: boolean) => listProjects({ mergeable, held }, projects, env),
  diff: (number: number, cwd?: string) => prDiff({ cwd }, number),
  approveAndLand: (number: number, headSha: string, tasks: TaskLike[], env: NodeJS.ProcessEnv, gate?: GateOptions, direct?: boolean, cwd?: string) => approveAndLand({ cwd }, number, headSha, tasks, env, gate, direct),
};

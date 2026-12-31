// The signals behind each Factory page step (lib/factory-step.ts), from what the server already holds: the last PR list
// GET /api/pr-flow read, the pattern run files and the factory's state. Nothing here calls GitHub or starts a process.
import { linkedPrs } from "../../lib/factory-board.ts";
import type { TaskStep } from "../../lib/factory-home.ts";
import { taskStep, type StepPr } from "../../lib/factory-step.ts";
import { headApproval, prTask, REVIEW_STARTED, reviewersOf, runOfBranch } from "../../lib/merge-sweep.ts";
import { runStatus } from "../../lib/pattern-runs.ts";
import { wholeNotes } from "../../lib/tasks.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- PR rows, run files and task records are JSON
type Json = any;
type RunOf = (id: string) => Json | undefined;
/** Remembers the PR lists the PRs page read and gives each task of a project its step. */
export type FactorySteps = {
  /** Keeps a PR list read at `at` and returns it unchanged. */
  remember<T>(flow: T, at: number): T;
  stepsOf(cfg: Json, tasks: Json[], now: number): Map<string, TaskStep>;
};

// A check run finishes within minutes, so an older list could name a step the PR has left.
export const PR_LIST_FRESH_MS = 5 * 60_000;
const SWEEP = "merge-sweep";
const ON_BOARD = ["building", "review", "blocked"];
const LIVE = ["running", "suspended"];

// Reads each run file at most once per request; a missing or unreadable one names no reviewer.
function runReader(cfg: Json): RunOf {
  const seen = new Map<string, Json | undefined>();
  return id => {
    if (!seen.has(id)) {
      let run: Json;
      try { run = runStatus(cfg, id); } catch { /* the run file is gone */ }
      seen.set(id, run);
    }
    return seen.get(id);
  };
}

const reviewerWorks = (run: Json): boolean => LIVE.includes(run?.status) && (run.live ?? []).some((token: Json) => token?.role === "reviewer");

// The run of the last review the sweep started for a task's PR.
const reviewRunOf = (task: Json): string | undefined => wholeNotes<Json>(task.progress)
  .findLast(note => note?.by === SWEEP && REVIEW_STARTED.test(String(note.text)))?.text.match(REVIEW_STARTED)[2];

type Linked = StepPr & { number: number; run?: Json };
// Each task's newest open PR: the one its review names, the sweep's own match, or the one PR only this task's notes name.
function linkPrs(rows: Json[], tasks: Json[], runOf: RunOf): Map<string, Linked> {
  const out = new Map<string, Linked>();
  const prs = rows.map(row => ({ number: row.number, url: row.url, headRefName: row.branch, headRefOid: row.headSha, row }));
  const newest = new Map(tasks.map(task => [task.id, linkedPrs(task, prs).at(-1)]));
  for (const pr of prs) {
    const id = runOfBranch(String(pr.headRefName));
    const run = id ? runOf(id) : undefined;
    const named = tasks.filter(task => newest.get(task.id) === pr);
    const task = pr.row.task ? tasks.find(item => item.id === pr.row.task) : prTask(tasks, pr, run, SWEEP, runOf) ?? (named.length === 1 ? named[0] : undefined);
    if (!task || (out.get(task.id)?.number ?? 0) > pr.number) continue;
    const approved = headApproval([task], pr.headRefOid, SWEEP, new Set([...reviewersOf(run, runOf), ...reviewersOf(runOf(reviewRunOf(task) ?? ""), runOf)]));
    out.set(task.id, { number: pr.number, headSha: pr.headRefOid, checks: pr.row.checks, approved: Boolean(pr.row.approved || approved), run });
  }
  return out;
}

/** `sweeping` says whether a project's factory tick, and so its merge sweep, runs. */
export function createFactorySteps({ sweeping }: { sweeping: (cfg: Json) => boolean }): FactorySteps {
  const lists = new Map<string, { at: number; prs: Json[] }>();
  return {
    // A repository whose list failed keeps its last good one, which ages out.
    remember(flow, at) {
      const { repos = [], prs = [] }: Json = flow ?? {};
      for (const repo of repos) if (repo.project && !repo.error) lists.set(repo.project, { at, prs: prs.filter((pr: Json) => pr.project === repo.project) });
      return flow;
    },
    stepsOf(cfg, tasks, now) {
      const list = lists.get(cfg.project);
      const board = tasks.filter(task => ON_BOARD.includes(task.status));
      const runOf = runReader(cfg);
      const linked = list && now - list.at < PR_LIST_FRESH_MS ? linkPrs(list.prs, board, runOf) : new Map<string, Linked>();
      const sweeps = sweeping(cfg);
      return new Map(board.map(task => {
        const pr = linked.get(task.id);
        const own = task.run ? runOf(task.run) : undefined;
        const review = runOf(reviewRunOf(task) ?? "");
        const reviewers = new Set([...reviewersOf(own, runOf), ...reviewersOf(review, runOf)]);
        return [task.id, taskStep(task, pr, { sweeping: sweeps, reviewing: [own, review, pr?.run].some(reviewerWorks), reviewers })];
      }));
    },
  };
}

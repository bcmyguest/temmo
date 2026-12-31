// The signals behind each Factory page step (lib/factory-step.ts), from what the server already holds: the last PR list
// read, the pattern run files and the factory's state. A read answers at once; an old PR list is read again behind it.
import { linkedPrs } from "../../lib/factory-board.ts";
import type { TaskStep } from "../../lib/factory-home.ts";
import { failureUnsettled, NAMES_PR, taskStep, type StepPr } from "../../lib/factory-step.ts";
import { headApproval, prTask, reviewersOf, runOfBranch } from "../../lib/merge-sweep.ts";
import { runStatus } from "../../lib/pattern-runs.ts";
import { readOwned } from "../../lib/sessions/registry.ts";
import { buildRunOf, reviewRunOf } from "../../lib/task-turn.ts";
import { wholeNotes } from "../../lib/tasks.ts";
import { createFactoryMerges, type Merges, type ReadMerged } from "./factory-merges.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- PR rows, run files and task records are JSON
type Json = any;
type RunOf = (id: string) => Json | undefined;
/** Remembers the PR lists the server read and gives each task of a project its step. */
export type FactorySteps = {
  /** Keeps a PR list read at `at` and returns it unchanged. */
  remember<T>(flow: T, at: number): T;
  /** The step of each open task, now, and whether a newer PR list is on its way. Only an open Factory page calls this. */
  read(cfg: Json, tasks: Json[], now: number): { steps: Map<string, TaskStep>; refreshing: boolean };
  /** The project's merged PRs as last read; undefined where the server has no way to read them. */
  merged(cfg: Json, now: number): Merges | undefined;
};

// A check run finishes within minutes, so a page never opens on an older list: it could name a step the PR has left.
export const PR_LIST_FRESH_MS = 5 * 60_000;
export const REFRESH_MS = 60_000;
export const BACKOFF_MS = 5 * 60_000;
const FAILURES_BEFORE_BACKOFF = 2;
// The open page reads every 60 s (web/app/factory-page.tsx); a longer gap means it was closed or hidden.
const VIEWING_GAP_MS = 150_000;
const SWEEP = "merge-sweep";
const REFRESHED = ["building", "review"];
// The PR list asks GitHub for this many (lib/pr-flow.ts listFlow), so a full one may leave open PRs out.
const LIST_MAX = 50;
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

// A runner session's record says whether it still runs; another session has none, so nobody can tell.
const writerOf = (cfg: Json) => (address: string): "here" | "gone" | "unknown" => {
  const record = readOwned(cfg, address.split("#")[1]);
  return !record ? "unknown" : record.status === "ended" ? "gone" : "here";
};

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

const namesPr = (task: Json): boolean => wholeNotes<Json>(task.progress).some(note => NAMES_PR.test(String(note?.text ?? "")));

type Refresh = { at: number; running: boolean; failures: number };
/** `sweeping` says whether a project's factory tick, and so its merge sweep, runs; `list` reads its PRs as the PRs page does. */
export function createFactorySteps({ sweeping, list: readList, merged }: { sweeping: (cfg: Json) => boolean; list: (cfg: Json) => Promise<Json>; merged?: ReadMerged }): FactorySteps {
  const lists = new Map<string, { at: number; prs: Json[] }>();
  const refreshes = new Map<string, Refresh>();
  const views = new Map<string, { opened: number; last: number }>();

  // When the page now reading was opened.
  function openedAt(project: string, now: number): number {
    const view = views.get(project);
    const opened = view && now - view.last < VIEWING_GAP_MS ? view.opened : now;
    views.set(project, { opened, last: now });
    return opened;
  }

  // One refresh per project at a time and per REFRESH_MS, or per BACKOFF_MS once it keeps failing. Returns whether one runs.
  function refresh(cfg: Json, now: number): boolean {
    const last = refreshes.get(cfg.project);
    if (last?.running) return true;
    const failures = last?.failures ?? 0;
    const wait = failures >= FAILURES_BEFORE_BACKOFF ? BACKOFF_MS : REFRESH_MS;
    if (now - Math.max(last?.at ?? -Infinity, lists.get(cfg.project)?.at ?? -Infinity) < wait) return false;
    const mine: Refresh = { at: now, running: true, failures };
    refreshes.set(cfg.project, mine);
    void readList(cfg).then(flow => {
      steps.remember(flow, now);
      mine.failures = flow?.repos?.some((repo: Json) => repo.project === cfg.project && !repo.error) ? 0 : failures + 1;
    }, () => { mine.failures = failures + 1; }).finally(() => { mine.running = false; });
    return true;
  }

  const steps: FactorySteps = {
    merged: merged ? createFactoryMerges(merged) : () => undefined,
    // A repository whose list failed keeps its last good one; an older read never replaces a newer one.
    remember(flow, at) {
      const { repos = [], prs = [] }: Json = flow ?? {};
      for (const repo of repos) if (repo.project && !repo.error && !((lists.get(repo.project)?.at ?? 0) > at)) lists.set(repo.project, { at, prs: prs.filter((pr: Json) => pr.project === repo.project) });
      return flow;
    },
    read(cfg, tasks, now) {
      const list = lists.get(cfg.project);
      const board = tasks.filter(task => ON_BOARD.includes(task.status));
      const runOf = runReader(cfg);
      const known = list ? linkPrs(list.prs, board, runOf) : new Map<string, Linked>();
      const listed = list && list.prs.length < LIST_MAX ? { at: list.at, open: new Set<number>(list.prs.map(pr => pr.number)) } : undefined;
      const wanted = board.some(task => REFRESHED.includes(task.status) ? known.has(task.id) || namesPr(task) : failureUnsettled(task, listed));
      const opened = openedAt(cfg.project, now);
      // A list that was fresh when the page opened stays in use while refreshes run, so a failing GitHub moves no step.
      const linked = list && (wanted ? opened : now) - list.at < PR_LIST_FRESH_MS ? known : new Map<string, Linked>();
      const refreshing = wanted && refresh(cfg, now);
      const sweeps = sweeping(cfg);
      return { refreshing, steps: new Map(board.map(task => {
        const found = linked.get(task.id);
        const pr = found && { ...found, at: list?.at };
        const own = runOf(buildRunOf(task) ?? "");
        const review = runOf(reviewRunOf(task) ?? "");
        const reviewers = new Set([...reviewersOf(own, runOf), ...reviewersOf(review, runOf)]);
        return [task.id, taskStep(task, pr, { sweeping: sweeps, reviewing: [own, review, pr?.run].some(reviewerWorks), reviewers, listed, clock: now, writer: writerOf(cfg) })];
      })) };
    },
  };
  return steps;
}

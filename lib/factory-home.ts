// The Factory page's data for one project: what needs the operator, the open board tasks (the client splits them by owner),
// what is ready, and what landed today and this week. Pure: callers pass the task list and the clock.
import { sortTasks } from "./task-order.ts";
// oxlint-disable-next-line typescript/no-explicit-any -- task records are JSON from the task store
type Json = any;

// The askers whose open question is a merge decision (lib/factory-board.ts MERGE_ASKERS).
const MERGE_ASKERS = ["merge-sweep", "land"];
// The progress line the merge sweep and the tick write when a PR lands (lib/merge-sweep.ts, lib/factory-board.ts).
const MERGED = /^merged #(\d+) at |^reconciled: \S*?(\d+)? merged$/;
const TEXT_MAX = 200;
const UP_NEXT = 3;
const MINUTE_MS = 60_000;
export const WEEK_MS = 7 * 24 * 60 * MINUTE_MS;
const BOARD = ["building", "review", "blocked"];

/** Where the operator stands on a Merge question (mergeAsk in lib/merge-ask.ts); typed here because the web type check follows this file. */
export type MergeAsk = "waiting" | "hold" | "merge";
export type NeedsYou = { id: string; title: string; question: string; options: string[] };
/** A Factory page step, set by lib/factory-step.ts; the types live here because the page's type check follows this file's imports. */
export type StepName = "build" | "check" | "review" | "land";
/**
 * The step, and when something failed: why, in words, and when it failed if known. `doing` is what happens now and since when:
 * `live` while Temmo's own code runs it, `aged` when the server cannot tell whether the agent that wrote it still works.
 */
export type TaskStep = { step: StepName; failure?: string; failedAt?: number; doing?: string; doingAt?: number; live?: true; aged?: true };
/** A building, review or blocked task with the fields the Tasks page's agenda grouping reads (web/lib/task-board.js). */
export type BoardTask = {
  id: string; title: string; status: string; owner: string; ownerRunningJobs: number; review: { decision?: string; stale?: boolean } | null;
  updated: number; last: { at: number } | null; activity: string; at: number;
  /** `resting`: nobody works on the step, so the bar marks only the steps before it. */
  resting?: boolean;
  /** The steps known to be done, for work that can skip one; without it, all before `step`. */
  done?: StepName[];
} & Partial<TaskStep>;
export type Landed = { id: string; title: string; at: number };
/** A project's PRs merged in the last days, as lib/pr-flow.ts listMerged reads them; `capped` when there may be more. */
export type MergedPrs = { prs: { number: number; title: string; at: number }[]; capped: boolean };
/** `refreshing`: a PR list is on its way, so the steps may change within seconds. */
export type FactoryHome = {
  refreshing?: boolean;
  needsYou: NeedsYou[]; board: BoardTask[]; ready: number; upNext: { id: string; title: string }[];
  landedToday: Landed[]; landedWeek: number;
  /** `tasks`: no list of merged PRs is known, so only tasks count. `capped`: the list was full, so there may be more. */
  landedFrom?: "tasks" | "capped";
};

const clip = (value: unknown): string => String(value ?? "").slice(0, TEXT_MAX);

// Local midnight of the day `now` falls on: what "today" means for the landed list.
const startOfDay = (now: number): number => { const day = new Date(now); day.setHours(0, 0, 0, 0); return day.getTime(); };

// A merge question the merge sweep or land still has open on an unfinished task (lib/tasks.ts askTask; an answer moves to question.answer).
function needsYou(tasks: Json[]): NeedsYou[] {
  return tasks
    .filter(task => task.status !== "done" && MERGE_ASKERS.includes(task.question?.by) && !task.question.answer && Array.isArray(task.question.options) && task.question.options.length > 0)
    .map(task => ({ id: task.id, title: clip(task.title), question: clip(task.question.text), options: task.question.options.map(String) }));
}

type Latest = { text: string; at: number };
// The newest progress line of a task and when it was written; the task's own update time when it has none.
function latest(task: Json): Latest {
  const last = task.progress?.at(-1);
  return { text: clip(last?.text), at: Number.isSafeInteger(last?.at) ? last.at : Number(task.updated) || 0 };
}

// The board fields the client needs: the owner, the review verdict and the two times its ages read.
function board(tasks: Json[]): BoardTask[] {
  return tasks.filter(task => BOARD.includes(task.status)).map(task => {
    const last = latest(task);
    return {
      id: task.id, title: clip(task.title), status: task.status, owner: clip(task.owner), ownerRunningJobs: Number(task.ownerRunningJobs) || 0,
      review: task.review ? { decision: task.review.decision, stale: Boolean(task.review.stale) } : null,
      updated: Number(task.updated) || 0, last: task.last?.at ? { at: task.last.at } : null, activity: last.text, at: last.at,
    };
  });
}

// A ready task is decided (the UI's "Ready") and every task it is blocked by is done.
function ready(tasks: Json[]): Json[] {
  const done = new Set(tasks.filter(task => task.status === "done").map(task => task.id));
  return tasks.filter(task => task.status === "decided" && (task.blockers ?? []).every((id: string) => done.has(id)));
}

type Landings = { today: Landed[]; week: number };
// Each merged PR once: under the task whose note names it, else under its own title.
function landed(tasks: Json[], now: number, prs: MergedPrs["prs"]): Landings {
  const from = startOfDay(now);
  const merges = new Map<string, Landed>();
  for (const task of tasks) for (const entry of task.progress ?? []) {
    const match = MERGED.exec(String(entry?.text ?? ""));
    if (!match || !Number.isSafeInteger(entry.at)) continue;
    const number = match[1] ?? match[2];
    const key = number ? `#${number}` : `${task.id}@${entry.at}`;
    if (!merges.has(key)) merges.set(key, { id: task.id, title: clip(task.title), at: entry.at });
  }
  for (const pr of prs) if (!merges.has(`#${pr.number}`)) merges.set(`#${pr.number}`, { id: `pr-${pr.number}`, title: clip(pr.title), at: pr.at });
  const week = [...merges.values()].filter(item => item.at > now - WEEK_MS);
  return { today: week.filter(item => item.at >= from).sort((a, b) => b.at - a.at), week: week.length };
}

/** The Factory page sections for one project. `now` is epoch ms; "today" is local midnight; `prs` are the project's merged PRs. */
export function factoryHome({ tasks = [], now, prs = [] }: { tasks?: Json[]; now: number; prs?: MergedPrs["prs"] }): FactoryHome {
  const merged = landed(tasks, now, prs);
  return {
    needsYou: needsYou(tasks),
    board: board(tasks),
    ready: ready(tasks).length,
    upNext: sortTasks(ready(tasks)).slice(0, UP_NEXT).map(task => ({ id: task.id, title: clip(task.title) })),
    landedToday: merged.today,
    landedWeek: merged.week,
  };
}

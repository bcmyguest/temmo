// Factory Home's data: what one project's factory needs from the operator, which runs are unsettled, what merged, bounced,
// released or failed today, which approved PRs are next to merge, and the schedules. Pure: callers pass the task store, the runs and the runner's schedules.
// oxlint-disable-next-line typescript/no-explicit-any -- task, run and schedule records are JSON from their stores
type Json = any;

// The askers whose open question is a merge decision (lib/factory-board.ts MERGE_ASKERS).
const MERGE_ASKERS = ["merge-sweep", "land"];
const UNSETTLED = ["running", "suspended"];
const CHILD_RUN = /^run:/;
const TEXT_MAX = 200;
const MINUTE_MS = 60_000;

export type NeedsYou = { id: string; title: string; question: string; options: string[] };
export type InProgress = { id: string; pattern: string; task: string; status: string; startedAt: number | null; sessions: string[]; tasks: { id: string; title: string; status: string }[] };
export type Today = { merged: number; bounced: number; released: number; failed: number };
export type NextToMerge = { id: string; title: string; head: string; pr: number | null; url: string | null };
export type Automation = { name: string; everyMinutes: number; last: { status: string; at: unknown } | null; next: unknown };
export type FactoryHome = { needsYou: NeedsYou[]; inProgress: InProgress[]; today: Today; nextToMerge: NextToMerge[]; automations: Automation[] };

const clip = (value: unknown): string => String(value ?? "").slice(0, TEXT_MAX);

// A merge question the merge sweep or land still has open on an unfinished task (lib/tasks.ts askTask; an answer moves to question.answer).
function needsYou(tasks: Json[]): NeedsYou[] {
  return tasks
    .filter((task) => {
      const question = task.question;
      return task.status !== "done" && MERGE_ASKERS.includes(question?.by) && !question.answer && Array.isArray(question.options) && question.options.length > 0;
    })
    .map((task) => ({ id: task.id, title: clip(task.title), question: clip(task.question.text), options: task.question.options.map(String) }));
}

// The session addresses a run holds: its instances and its role sessions, without child runs (run:<id>).
function sessionsOf(run: Json): string[] {
  const out = new Set<string>();
  for (const address of [...Object.values(run.instances ?? {}).flat(), ...Object.values(run.sessions ?? {})]) {
    if (typeof address === "string" && address && !CHILD_RUN.test(address)) out.add(address);
  }
  return [...out];
}

function inProgress(runs: Json[], tasks: Json[]): InProgress[] {
  return runs
    .filter((run) => UNSETTLED.includes(run?.status))
    .map((run) => ({
      id: run.id,
      pattern: clip(run.pattern),
      task: clip(run.task),
      status: run.status,
      startedAt: Number.isSafeInteger(run.startedAt) ? run.startedAt : null,
      sessions: sessionsOf(run),
      tasks: tasks.filter((task) => task.run === run.id && task.status !== "done").map((task) => ({ id: task.id, title: clip(task.title), status: task.status })),
    }));
}

// Local midnight of the day `now` falls on: what "today" means for the counts.
const startOfDay = (now: number): number => { const day = new Date(now); day.setHours(0, 0, 0, 0); return day.getTime(); };

// The progress lines the tick and the merge sweep write, by prefix; each counts once, on the day its entry was written.
const OUTCOMES: [keyof Today, RegExp][] = [
  ["merged", /^merged #\d+ at |^reconciled: \S+ merged$/],
  ["bounced", /^bounced #\d+ at /],
  ["released", /^released: /],
  ["failed", /^merge refused #\d+ at /],
];

function today(tasks: Json[], now: number): Today {
  const from = startOfDay(now);
  const counts: Today = { merged: 0, bounced: 0, released: 0, failed: 0 };
  for (const task of tasks) {
    for (const entry of task.progress ?? []) {
      if (!(entry?.at >= from)) continue;
      const text = String(entry.text ?? "");
      const outcome = OUTCOMES.find(([, pattern]) => pattern.test(text));
      if (outcome) counts[outcome[0]] += 1;
    }
  }
  return counts;
}

// The latest approved head and PR of each review task: "approved <sha>" on the task (lib/merge-sweep.ts headApproval),
// the PR its newest link or "PR #N" names. A task with no approval, or not in review, is not next to merge.
const APPROVED = /\bapproved ([0-9a-f]{40})\b/;
const PR_LINK = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)/;
const PR_REF = /\bPR #(\d+)\b/;

function nextToMerge(tasks: Json[]): NextToMerge[] {
  return tasks
    .filter((task) => task.status === "review")
    .flatMap((task) => {
      const entries: string[] = (task.progress ?? []).map((entry: Json) => String(entry?.text ?? ""));
      const head = [...entries].reverse().map((text) => APPROVED.exec(text)?.[1]).find(Boolean);
      if (!head) return [];
      const link = [...entries].reverse().map((text) => PR_LINK.exec(text)).find(Boolean);
      const ref = [...entries].reverse().map((text) => PR_REF.exec(text)).find(Boolean);
      const pr = link ? Number(link[1]) : ref ? Number(ref[1]) : null;
      return [{ id: task.id, title: clip(task.title), head, pr, url: link ? link[0] : null }];
    });
}

function automations(schedules: Json[] | undefined): Automation[] {
  return (schedules ?? []).map((item) => ({
    name: String(item.name),
    everyMinutes: item.everyMs / MINUTE_MS,
    last: item.last ? { status: String(item.last.status), at: item.last.scheduledTime ?? null } : null,
    next: item.nextRun ?? null,
  }));
}

/** The Factory Home sections for one project. `now` is epoch ms; `today` counts progress lines written since local midnight. */
export function factoryHome({ tasks = [], runs = [], schedules, now }: { tasks?: Json[]; runs?: Json[]; schedules?: Json[]; now: number }): FactoryHome {
  return {
    needsYou: needsYou(tasks),
    inProgress: inProgress(runs, tasks),
    today: today(tasks, now),
    nextToMerge: nextToMerge(tasks),
    automations: automations(schedules),
  };
}

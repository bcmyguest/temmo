// What happens on a task right now: `now` on the stored task, replaced in place and never appended, so the history holds no
// activity lines. `work` is what Temmo's own code does or did last (a verify, a review, a merge); `line` is the agent's own
// short line. Older Temmo versions keep the field as they found it. docs/tasks.md#now
import { readlinkSync } from "node:fs";
import { hostname } from "node:os";
import type { StepName } from "./factory-home.ts";
import { pidAlive, procStart } from "./store.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- a stored task record, or a field of one, that another version may have written
type Json = any;

/** One command of a verify or a merge may run this long (lib/land.ts LAND_RUN_TIMEOUT_MS), so running work holds its entry as long. */
export const WORK_LIMIT_MS = 10 * 60_000;
// Several commands in a row renew the entry, but never past this: a hung writer must not hold it for ever.
export const WORK_TOTAL_MS = 60 * 60_000;
const RENEW_MS = WORK_LIMIT_MS / 2;
export const LINE_MAX = 80;
const STEP_NAMES = ["build", "check", "review", "land"];

/** How a pattern run or a review moved the task: to a reviewer, back to its builder, or approved. */
export type Turn = "review" | "back" | "approved";
/** `until` marks work still running, with the process that runs it; `next` is a mark that came while it ran. */
export type NowWork = {
  by: string; step: StepName; text: string; at: number; head?: string; failure?: string; turn?: Turn;
  pid?: number; start?: number | null; where?: string; until?: number; next?: NowWork;
};
export type NowLine = { by: string; text: string; at: number };
export type TaskNow = { work?: NowWork; line?: NowLine };
export type NowChange =
  | { kind: "start"; work: NowWork }
  | { kind: "renew"; of: NowWork; until: number }
  | { kind: "finish"; of: NowWork; result?: NowWork }
  | { kind: "mark"; work: NowWork }
  | { kind: "line"; by: string; text: string };

/** The task store as work writes to it; a store without `now` (a test's stand-in, an older copy) records nothing. */
export type NowStore = { now?: (id: string, change: NowChange, at?: number) => Promise<boolean> };
/** The task that a piece of work belongs to, and the name it writes under. */
export type Book = { tasks: NowStore; id: string; by: string };

/** One line of plain text: control and format characters out, spaces joined, cut at LINE_MAX with an ellipsis. */
export function lineText(value: unknown): string {
  const chars = [...String(value ?? "").replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, " ").replace(/\s+/g, " ").trim()];
  return chars.length > LINE_MAX ? `${chars.slice(0, LINE_MAX - 1).join("").trimEnd()}…` : chars.join("");
}

let here: string | undefined;
/** Where a pid means something: this host and its pid namespace. */
export function processPlace(): string {
  if (here === undefined) {
    let namespace = "";
    try { namespace = readlinkSync("/proc/self/ns/pid"); } catch { /* no /proc: the host name alone */ }
    here = `${hostname()} ${namespace}`;
  }
  return here;
}

const validWork = (work: Json): boolean => Boolean(work) && typeof work === "object" && STEP_NAMES.includes(work.step) && Number.isFinite(work.at) && typeof work.text === "string" && typeof work.by === "string";
const validLine = (line: Json): boolean => Boolean(line) && typeof line === "object" && Number.isFinite(line.at) && typeof line.text === "string" && typeof line.by === "string";

/** Whether work still runs: before its `until`, and, where the reader can see the writer's process, that process still lives. */
export function isLive(work: NowWork | undefined, now: number, place = processPlace()): boolean {
  if (!work?.until || work.until <= now) return false;
  if (work.where !== place || !Number.isInteger(work.pid)) return true;
  const start = procStart(work.pid as number);
  return pidAlive(work.pid as number) && (work.start === undefined || work.start === null || start === work.start);
}

/** What a reader may believe of task.now: running work, else what the last work left, and the agent's line. */
export type Reading = { live?: NowWork; settled?: NowWork; line?: NowLine };
export function readNow(task: Json, now: number): Reading {
  if (!task?.now || typeof task.now !== "object" || task.status === "done") return {};
  const line = validLine(task.now.line) ? { line: task.now.line } : {};
  const work = task.now.work;
  if (!validWork(work)) return line;
  if (isLive(work, now)) return { live: work, ...line };
  // Work that stopped without a result says nothing about its step; a mark that came meanwhile stands.
  const settled = work.until ? work.next : work;
  return { ...(validWork(settled) ? { settled } : {}), ...line };
}

const own = (task: Json, of: NowWork): boolean => {
  const work = task.now?.work;
  return Boolean(work?.until) && work.at === of.at && work.pid === of.pid && work.where === of.where && work.by === of.by;
};

function put(task: Json, part: "work" | "line", value: NowWork | NowLine | undefined): void {
  const next = { ...task.now, [part]: value };
  if (value === undefined) delete next[part];
  if (Object.keys(next).length) task.now = next;
  else delete task.now;
}

/** Applies one change to a stored task; false when it changes nothing, so the store is not written. `updated` never moves. */
export function applyNow(task: Json, change: NowChange, now: number): boolean {
  if (task.status === "done") return false;
  const work: NowWork | undefined = task.now?.work;
  if (change.kind === "start") put(task, "work", change.work);
  else if (change.kind === "line") {
    const text = lineText(change.text);
    if (!text) throw new Error("now needs one line of text");
    const last = task.now?.line;
    const turned = work?.turn && last && work.at > last.at;
    if (last?.by === change.by && last.text === text && !turned) return false;
    put(task, "line", { by: change.by, text, at: now });
  } else if (change.kind === "mark") {
    if (isLive(work, now)) {
      if (same(work?.next, change.work)) return false;
      put(task, "work", { ...work as NowWork, next: change.work });
    } else {
      if (same(work, change.work)) return false;
      put(task, "work", change.work);
    }
  } else {
    if (!own(task, change.of)) return false;
    if (change.kind === "renew") put(task, "work", { ...work as NowWork, until: change.until });
    else put(task, "work", change.result?.failure ? change.result : work?.next ?? change.result);
  }
  return true;
}

const same = (a: NowWork | undefined, b: NowWork): boolean => Boolean(a) && !a?.until && a?.by === b.by && a.step === b.step && a.text === b.text && a.turn === b.turn;

export type Held = Map<string, { status: string; owner?: string; line?: string }>;
export const heldOf = (tasks: Json[]): Held => new Map(tasks.map(task => [task.id, { status: task.status, owner: task.owner, line: JSON.stringify(task.now?.line) }]));

/**
 * After a store write: a task whose status or owner changed drops what no longer holds. A done task keeps no `now`; a line
 * and settled work belong to the state they were written in, except that a failure explains the review or block after it.
 * A task that starts building, or gets another builder, says so.
 */
export function followStatus(tasks: Json[], before: Held): void {
  for (const task of tasks) {
    const last = before.get(task.id);
    if (last?.status === task.status && last?.owner === task.owner) continue;
    if (task.status === "done") { delete task.now; continue; }
    const work: NowWork | undefined = task.now?.work;
    if (task.now?.line && JSON.stringify(task.now.line) === last?.line) put(task, "line", undefined);
    if (work && !work.until && !(work.failure && ["review", "blocked"].includes(task.status))) put(task, "work", undefined);
    if (task.status === "building" && task.owner && last?.status !== "review" && !task.now?.work) put(task, "work", { by: task.owner, step: "build", text: "build started", at: task.updated });
  }
}

/** The one open task that this work belongs to: by id, by its owner, or by its pattern run. Undefined when none or several match. */
export function bookFor(tasks: (NowStore & { list?: () => Json[] }) | undefined, { task, owner, run }: { task?: string; owner?: string; run?: string }, by: string): Book | undefined {
  if (!tasks?.now || !tasks.list) return undefined;
  let open: Json[];
  try { open = tasks.list().filter(item => ["building", "review", "blocked"].includes(item.status)); } catch { return undefined; }
  for (const mine of [(item: Json) => item.id === task, (item: Json) => Boolean(owner) && item.owner === owner && item.status !== "blocked", (item: Json) => Boolean(run) && (item.run === run || item.id === run)]) {
    const found = open.filter(mine);
    if (found.length === 1) return { tasks, id: found[0].id, by };
    if (found.length > 1) return undefined;
  }
  return undefined;
}

type Outcome = { text: string; failure?: string; head?: string };
/**
 * Runs `work` and shows it on its task: started, renewed while it runs, and replaced by its outcome. A thrown error or an
 * outcome of null clears it. A store that cannot be written never fails the work.
 */
export async function trackWork<T>(book: Book | undefined, { step, text, head }: { step: StepName; text: string; head?: string }, work: () => Promise<T>, outcome: (result: T) => Outcome | null): Promise<T> {
  if (!book?.tasks.now) return work();
  const write = (change: NowChange) => book.tasks.now?.(book.id, change).then(() => undefined, () => undefined);
  const at = Date.now();
  const entry: NowWork = { by: book.by, step, text, at, ...(head ? { head } : {}), pid: process.pid, start: procStart(process.pid), where: processPlace(), until: at + WORK_LIMIT_MS };
  await write({ kind: "start", work: entry });
  const timer = setInterval(() => {
    const until = Math.min(Date.now() + WORK_LIMIT_MS, at + WORK_TOTAL_MS);
    if (until > Date.now()) void write({ kind: "renew", of: entry, until });
  }, RENEW_MS);
  timer.unref();
  let done: Outcome | null = null;
  try {
    const result = await work();
    done = outcome(result);
    return result;
  } finally {
    clearInterval(timer);
    await write({ kind: "finish", of: entry, ...(done ? { result: { by: book.by, step, at: Date.now(), ...(head ? { head } : {}), ...done } } : {}) });
  }
}

/** The words of a merge or verify that failed, short enough for a card. */
export const failureOf = (what: string, why: unknown): string => `${what}: ${lineText(why) || "no reason given"}`;

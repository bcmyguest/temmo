// Who writes a task's `now` (lib/task-now.ts) besides the code that verifies and merges: a pattern run's handoffs, the agent that
// works on the task, and the runner for a session whose turn ended without a word.
import { reviewersOf, REVIEW_STARTED } from "./merge-sweep.ts";
import type { Cfg } from "./messaging.ts";
import { runIds, runStatus, sessionsOfRun } from "./pattern-runs.ts";
import { readOwned } from "./sessions/registry.ts";
import { type Book, bookFor, type NowWork } from "./task-now.ts";
import { openTasks, ownedBuilding, wholeNotes } from "./tasks.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- run files and task records are JSON
type Json = any;
type Env = NodeJS.ProcessEnv;

const REVIEWER = "reviewer";
/** What an agent that owns a task is asked to do. */
export const NOW_NOTE = "Say what you are doing on your task in one short line: task_update id=<task> now=\"running the tests\". Write it when you start and again only when the kind of work changes; each line replaces the last.";

// The roles of Temmo's own patterns that build or review one task.
const TASK_ROLES = new Set(["feature/engineer", "feature/reviewer", "feature/senior", "review/reviewer"]);

/** The brief lines a pattern role gets about its task: NOW_NOTE for a role that builds or reviews one, else none. */
export const briefNow = (pattern: unknown, role: string): string[] => TASK_ROLES.has(`${pattern}/${role}`) ? [NOW_NOTE] : [];

/** The task that a runner session's work belongs to, or undefined. */
export function sessionBook(cfg: { project: string }, address: string, run: string | undefined, env: Env): Book | undefined {
  return bookFor(openTasks(cfg.project, env), { owner: address, ...(run ? { run } : {}) }, address);
}

/** The mark a fired handoff leaves: to a reviewer, back from one, or approved; undefined for every other handoff. */
function markOf(run: Json, record: Json): NowWork | undefined {
  const base = { by: `run:${run.id}`, at: Date.now() };
  if (record.to === REVIEWER) return { ...base, step: "review", text: "review started", turn: "review" };
  if (record.from !== REVIEWER) return undefined;
  if (record.on === "approved") return { ...base, step: "land", text: "approved", turn: "approved" };
  return record.to === "done" ? undefined : { ...base, step: "build", text: "changes requested", turn: "back" };
}

/** Shows a run's handoff on the one task the run builds; an unreadable store or no single task leaves the handoff as it is. */
export async function recordHandoff(cfg: Cfg, run: Json, record: Json, env: Env): Promise<void> {
  const mark = record && markOf(run, record);
  if (!mark) return;
  try {
    const tasks = openTasks(cfg.project, env);
    const book = [{ task: run.taskId, run: run.id }, ...sessionsOfRun(run).map(owner => ({ owner }))].reduce<Book | undefined>((found, by) => found ?? bookFor(tasks, by, mark.by), undefined);
    if (book) await tasks.now(book.id, { kind: "mark", work: mark });
  } catch { /* the handoff stands without its mark */ }
}

/** The pattern run that builds a task: the one it names, else the one whose handoff last marked it. */
export const buildRunOf = (task: Json): string | undefined => task.run ?? /^run:([a-z0-9]{6,32})$/.exec((task.now?.work?.next ?? task.now?.work)?.by)?.[1];

/** The run of the last review the merge sweep started for a task's PR. */
export const reviewRunOf = (task: Json): string | undefined => wholeNotes<Json>(task.progress)
  .findLast(note => note?.by === "merge-sweep" && REVIEW_STARTED.test(String(note.text)))?.text.match(REVIEW_STARTED)[2];

/** Whether `address` may say what happens on the task: its owner, the operator, or a session that reviews it or shares its run. */
export function mayWriteLine(cfg: Cfg, task: Json, address: string): boolean {
  if (address === task.owner || address.startsWith("operator#")) return true;
  const runOf = (id: string): Json => { try { return runStatus(cfg, id); } catch { return undefined; } };
  const named = [buildRunOf(task), reviewRunOf(task)].filter((id): id is string => Boolean(id)).map(runOf);
  if (named.some(run => run && (reviewersOf(run, runOf).has(address) || sessionsOfRun(run).includes(address)))) return true;
  // A task that names no run: a live run that holds both its owner and this session.
  return Boolean(task.owner) && !task.run && runIds(cfg).map(runOf).some(run => run?.status === "running" && sessionsOfRun(run).includes(address) && sessionsOfRun(run).includes(task.owner));
}

/** The note a session that owns a building task still needs: none once it wrote a line, and none in a pattern run, whose brief has it. */
export function nowNote(cfg: Json, env: Env = process.env): string {
  try {
    if (readOwned(cfg, cfg.session)?.patternRole) return "";
    const address = `${cfg.peer}#${cfg.session}`;
    return ownedBuilding(cfg, env).some(task => task.now?.line?.by !== address) ? NOW_NOTE : "";
  } catch { return ""; }
}

/** One line for what a turn's tool calls did: its last commit, else its last check, else the files it wrote. */
export function lineOfTurn({ changes, verification }: { changes: string[]; verification: string[] }): string {
  const commit = changes.findLast(line => line.startsWith("Committed"));
  if (commit) return commit;
  if (verification.length) return verification.at(-1) ?? "";
  const last = changes.at(-1);
  return last && changes.length > 1 ? `${last} and ${changes.length - 1} more` : last ?? "";
}

/** At a turn's end: when the session owns one building task and wrote nothing on it since `since`, its tool calls speak for it. */
export async function recordTurnLine(cfg: Json, address: string, since: number, lines: { changes: string[]; verification: string[] }, env: Env): Promise<void> {
  try {
    const [peer, session] = address.split("#");
    const [task, ...others] = ownedBuilding({ project: cfg.project, peer, session }, env);
    const text = lineOfTurn(lines);
    if (!task || others.length || !text) return;
    if (task.now?.line?.by === address && task.now.line.at >= since) return;
    if (task.progress.some((note: Json) => note.by === address && note.at >= since)) return;
    await openTasks(cfg.project, env).now(task.id, { kind: "line", by: address, text });
  } catch { /* no line is written */ }
}

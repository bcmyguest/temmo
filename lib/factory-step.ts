// Which of the Factory page's four steps a task is at, from its status, its notes, its PR and the factory. Pure: callers pass what the
// server already holds. The furthest step any signal supports wins; with no signal a task is at Build, or Review when its status says so.
import type { StepName, TaskStep } from "./factory-home.ts";
import { nowSignals } from "./factory-now.ts";
import { wholeNotes } from "./tasks.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- task records are JSON from the task store
type Json = any;

const STEPS: StepName[] = ["build", "check", "review", "land"];
/** A task's open PR as the PR list read it at `at`; `approved` is the merge sweep's reading of this exact head. */
export type StepPr = { headSha: string; checks: string; approved: boolean; at?: number };
/** The open PRs of the project as last read, when that read held all of them. */
export type Listed = { at: number; open: Set<number> };
/** `sweeping`: the factory's tick runs the merge sweep. `reviewing`: a reviewer session holds the task's run. `reviewers`: whose approvals count.
 * `writer`: whether the session that wrote a line still runs. */
export type StepFactory = { sweeping: boolean; reviewing: boolean; reviewers: Set<string>; listed?: Listed; clock?: number; writer?: (address: string) => "here" | "gone" | "unknown" };

const MERGE_ASKERS = ["merge-sweep", "land"];
// The names the merge sweep and land write task notes under (lib/merge-sweep.ts, lib/land-sweep.ts, lib/land.ts).
const SWEEPS = ["merge-sweep", "land-sweep", "land"];
// Writers whose notes say nothing about the builder's progress, so a failure stands past them.
const BOOKKEEPERS = [...SWEEPS, "factory-stall"];
const BOUNCED = /^bounced #(\d+) at ([0-9a-f]{40}): failing checks: ([^;]*)/;
const REFUSED = /^merge refused #(\d+) at ([0-9a-f]{40}): (.*?)(?:; rebase onto main and push)?$/;
// A sweep note after which an earlier approval no longer moves the PR to a merge.
const REOPENED = /^(?:bounced|merge refused|dropped approval|review requested|review started|review result|findings told) /;
const APPROVED = /\bapproved [0-9a-f]{40}\b/;
export const NAMES_PR = /\/pull\/\d+|#\d+/;
const CHECKS_SHOWN = 2;
const WHY_MAX = 120;

export type Note = { at: number; by: string; text: string };
const notesOf = (task: Json): Note[] => wholeNotes<Json>(task.progress).map(note => ({ at: Number(note?.at) || 0, by: String(note?.by ?? ""), text: String(note?.text ?? "") }));

/** "checks failed: a, b and 2 more"; just "checks failed" when no check is named. */
function checksFailed(list = ""): string {
  const names = [...new Set(list.split(",").map(name => name.trim()).filter(name => name && name !== "unnamed"))];
  if (!names.length) return "checks failed";
  const more = names.length - CHECKS_SHOWN;
  return `checks failed: ${names.slice(0, CHECKS_SHOWN).join(", ")}${more > 0 ? ` and ${more} more` : ""}`.slice(0, WHY_MAX);
}

const lastSweep = (notes: Note[]): Note | undefined => notes.findLast(note => SWEEPS.includes(note.by) && REOPENED.test(note.text));

/** A PR is over when a list of the open ones, read after the note about it, leaves it out: merged or closed, its failure no longer holds. */
export const closedSince = (number: number, at: number, listed: Listed | undefined): boolean => listed !== undefined && listed.at >= at && !listed.open.has(number);

/** Whether the task's last sweep note is a failure and no list read since then says if its PR is still open. */
export function failureUnsettled(task: Json, listed: Listed | undefined): boolean {
  const last = lastSweep(notesOf(task));
  return Boolean(last && (BOUNCED.test(last.text) || REFUSED.test(last.text)) && !(listed && listed.at >= last.at));
}

// The sweep's last note of a failure at this head: a bounce until its builder writes again, a refused merge while the task is blocked.
function noted(task: Json, notes: Note[], pr: StepPr | undefined, listed: Listed | undefined): TaskStep[] {
  const last = lastSweep(notes);
  if (!last) return [];
  const bounced = BOUNCED.exec(last.text);
  const refused = REFUSED.exec(last.text);
  const [, number, sha] = bounced ?? refused ?? [];
  if (!sha || (pr && pr.headSha !== sha) || closedSince(Number(number), last.at, listed)) return [];
  if (refused) return task.status === "blocked" ? [{ step: "land", failure: `merge refused: ${refused[3]}`.slice(0, WHY_MAX), failedAt: last.at }] : [];
  // The PR list, when it is fresh, says whether the checks still fail; without it a bounce holds only until someone moves on.
  const movedOn = task.status === "review" || notes.slice(notes.indexOf(last) + 1).some(note => !BOOKKEEPERS.includes(note.by));
  if (pr ? pr.checks !== "failure" : movedOn) return [];
  return [{ step: "check", failure: checksFailed(bounced?.[3]), failedAt: last.at }];
}

// The sweep asks about a merge only for an approved PR; an open question or a Merge answer stands until a later note reopens the PR.
function asked(task: Json, notes: Note[]): boolean {
  const question = task.question;
  if (!MERGE_ASKERS.includes(question?.by) || (question.answer && question.answer.text !== "Merge")) return false;
  return !notes.some(note => SWEEPS.includes(note.by) && REOPENED.test(note.text) && note.at > (Number(question.at) || 0));
}

// Without a fresh PR list: a reviewer's approval on a task that names a PR, with no later sweep note that reopens it.
function approvedInNotes(notes: Note[], reviewers: Set<string>): boolean {
  const at = notes.findLastIndex(note => reviewers.has(note.by) && APPROVED.test(note.text));
  if (at < 0 || !notes.some(note => NAMES_PR.test(note.text))) return false;
  return !notes.slice(at + 1).some(note => SWEEPS.includes(note.by) && REOPENED.test(note.text));
}

// The sweep told the builder what a review found at this head, and the head has not moved since.
function handedBack(task: Json, notes: Note[], pr: StepPr | undefined, factory: StepFactory): boolean {
  const told = /^findings told #\d+ at ([0-9a-f]{40})/.exec(lastSweep(notes)?.text ?? "")?.[1];
  return Boolean(told) && task.status === "building" && !factory.reviewing && (!pr || pr.headSha === told);
}

/** The step a task is at. `pr` is undefined when no PR is linked, GitHub did not answer, or the last PR list is old. */
export function taskStep(task: Json, pr: StepPr | undefined, factory: StepFactory): TaskStep {
  const notes = notesOf(task);
  // What Temmo's code runs right now says where the task is; the rest is read only between two such pieces of work.
  const now = nowSignals({ task, notes, pr, factory, sweptAt: lastSweep(notes)?.at ?? 0 });
  if (now.live) return now.live;
  const signals: TaskStep[] = [{ step: "build" }, ...(now.step ? [now.step] : [])];
  const check = task.review?.decision ? undefined : task.review?.check;
  if (!pr && Number.isInteger(check?.code) && check.code !== 0) signals.push({ step: "check", failure: "its own check failed", ...(task.review.at ? { failedAt: task.review.at } : {}) });
  if (pr?.checks === "failure") signals.push({ step: "check", failure: checksFailed() });
  if (pr?.checks === "pending") signals.push({ step: "check" });
  signals.push(...noted(task, notes, pr, factory.listed));
  if (task.status === "review" || factory.reviewing || pr?.checks === "success") signals.push({ step: "review" });
  const approved = pr ? pr.approved && pr.checks !== "failure" : approvedInNotes(notes, factory.reviewers);
  if ((approved && factory.sweeping) || asked(task, notes)) signals.push({ step: "land" });
  const { step } = now.back || handedBack(task, notes, pr, factory) ? signals[0] : signals.reduce((far, signal) => STEPS.indexOf(signal.step) >= STEPS.indexOf(far.step) ? signal : far);
  // The furthest failure, the more detailed one listed later; it stays in words when a later step is the current one.
  const failed = signals.filter(signal => signal.failure).reduce<TaskStep | undefined>((far, signal) => !far || STEPS.indexOf(signal.step) >= STEPS.indexOf(far.step) ? signal : far, undefined);
  return { step, ...(failed?.failure ? { failure: failed.failure } : {}), ...(failed?.failedAt ? { failedAt: failed.failedAt } : {}), ...(failed ? {} : now.said) };
}

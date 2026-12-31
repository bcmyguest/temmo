// What a task's `now` (lib/task-now.ts) says about its step on the Factory page, and what of it still holds. Pure but for one
// look at the writer's process.
import type { TaskStep } from "./factory-home.ts";
import { closedSince, type Note, type StepFactory, type StepPr } from "./factory-step.ts";
import { type NowLine, type NowWork, readNow } from "./task-now.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- task records are JSON from the task store
type Json = any;
/** `step`: a signal beside the others. `back`: the task is with its builder again, whatever its PR says. */
export type NowSignals = { live?: TaskStep; step?: TaskStep; back?: true; said?: Pick<TaskStep, "doing" | "doingAt" | "aged"> };
type Reading = { task: Json; notes: Note[]; pr?: StepPr; factory: StepFactory; sweptAt: number };

const said = (from: { text: string; at: number }) => ({ doing: from.text, doingAt: from.at });

// What the last verify, merge or handoff left, unless something newer has overtaken it.
function holds(work: NowWork, { task, pr, factory, sweptAt }: Reading): boolean {
  if (sweptAt > work.at) return false;
  if (work.turn === "review") return factory.reviewing;
  if (work.turn === "back") return task.status === "building" && !factory.reviewing;
  const newer = (pr?.at ?? 0) > work.at;
  if (work.head && pr && newer && (pr.headSha !== work.head || (work.step === "check" && pr.checks === "success"))) return false;
  const number = /#(\d+)/.exec(work.text)?.[1];
  return !number || !closedSince(Number(number), work.at, factory.listed);
}

// The agent's own line, while its writer still works on the task and has said nothing since.
function lineHolds(line: NowLine, work: NowWork | undefined, { task, notes, factory }: Reading): boolean {
  if (!["building", "review"].includes(task.status) || (work && (work.turn || work.step === "land") && work.at > line.at)) return false;
  if (line.by !== task.owner && !factory.reviewers.has(line.by) && !line.by.startsWith("operator#")) return false;
  return factory.writer?.(line.by) !== "gone" && !notes.some(note => note.by === line.by && note.at > line.at);
}

export function nowSignals(reading: Reading): NowSignals {
  const { task, notes, pr, factory } = reading;
  const { live, settled, line } = readNow(task, factory.clock ?? Date.now());
  if (live) return { live: { step: live.step, live: true, ...said(live) } };
  const work = settled && holds(settled, reading) ? settled : undefined;
  const spoken = line && lineHolds(line, work, reading) ? { ...said(line), ...(factory.writer?.(line.by) === "here" ? {} : { aged: true as const }) } : undefined;
  if (!work) return spoken ? { said: spoken } : {};
  // Without a PR list the entry places the task; with one, the PR's own checks and approval do.
  const places = work.failure || (!pr && (work.step !== "land" || factory.sweeping));
  const fresh = !notes.some(note => note.at > work.at);
  return {
    ...(work.turn === "back" ? { back: true as const } : {}),
    ...(places ? { step: { step: work.step, ...(work.failure ? { failure: work.failure, failedAt: work.at } : {}) } } : {}),
    ...(spoken ? { said: spoken } : fresh ? { said: said(work) } : {}),
  };
}

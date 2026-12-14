// The factory brief's board line: the task store's state, read fresh at each handoff, so a role acts on the board and
// not on an older note that says work waits on someone.
import { createHash } from "node:crypto";
import { openTasks } from "./tasks.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- task records
type Json = any;

const SHOWN = ["decided", "building", "review", "blocked"];
const IDS_MAX = 6;
// The PM brief's round line: an idle round moved no task, so it counts toward no cadence.
export const IDLE_ROUND = "Idle round: no task changed status since your last brief. It is no active round: it counts toward no scout or direction cadence. Resolve the stall first: unblock, split, re-decide or close what the board shows.";
export const ACTIVE_ROUND = "Active round: tasks changed status since your last brief.";

export interface BoardSummary { line: string; fingerprint: string }

const ids = (list: Json[]): string => {
  const shown = list.slice(0, IDS_MAX).map((task) => task.id).join(", ");
  return list.length > IDS_MAX ? `${shown}, +${list.length - IDS_MAX}` : shown;
};

/**
 * The board line (counts and ids per open status, and the tasks whose question waits on the operator) and a
 * fingerprint of every task's id and status; both empty when the store is unreadable.
 */
export function boardSummary(project: string, env: NodeJS.ProcessEnv = process.env): BoardSummary {
  let tasks: Json[];
  try { tasks = openTasks(project, env).list(); } catch { return { line: "", fingerprint: "" }; }
  const parts = SHOWN.map((status) => {
    const list = tasks.filter((task) => task.status === status);
    return `${status} ${list.length}${list.length ? ` (${ids(list)})` : ""}`;
  });
  const asks = tasks.filter((task) => task.status !== "done" && task.question && !task.question.answer);
  parts.push(`questions waiting on the operator: ${asks.length ? ids(asks) : "none"}`);
  const fingerprint = createHash("sha256").update(tasks.map((task) => `${task.id}:${task.status}`).sort().join("\n")).digest("hex").slice(0, 16);
  return { line: `Board now, from the task store (it overrides any older note): ${parts.join("; ")}.`, fingerprint };
}

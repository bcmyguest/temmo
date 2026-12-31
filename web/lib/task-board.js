// Task board view model: status columns, the status filter and the clock its ages read.
import { sortTasks } from "../../lib/task-order.ts";
import { isLiveState, STATE_LABELS } from "./session-state.js";

export { ageOf } from "./age.js";
export const COLUMNS = ["open", "decided", "building", "review", "blocked", "done"];
export const FILTERS = ["all", ...COLUMNS];
// The stored status stays "decided"; the UI calls it Ready, the operator approved it and a builder has not started.
export const STATUS_LABEL = { open: "Open", decided: "Ready", building: "Building", review: "Review", blocked: "Blocked", done: "Done" };

/** [status, tasks] per column in column order, each sorted by priority; a filter other than "all" keeps one column. */
export function columnsOf(tasks, filter = "all") {
  const shown = filter === "all" ? COLUMNS : [filter];
  return shown.map(status => [status, sortTasks(tasks.filter(task => task.status === status))]);
}

/** {status: count} for every status, so the filter row does not rescan the list once per status. */
export function countsOf(tasks) {
  const counts = Object.fromEntries(COLUMNS.map(status => [status, 0]));
  for (const task of tasks) if (counts[task.status] !== undefined) counts[task.status] += 1;
  return counts;
}

/** The word every view shows for a status: capitalized, and "Ready" for decided. */
export function statusLabel(status) {
  return STATUS_LABEL[status] ?? status;
}

/**
 * The clock the board renders at: the finest unit any card's age prints. A card under a minute prints seconds, so the
 * board follows the real clock; otherwise the clock is rounded down to the minute, hour or day it prints, which leaves
 * every age string exact while a per-second tick no longer touches a single column.
 */
export function boardClock(tasks, now) {
  let finest = 86_400_000;
  for (const task of tasks) {
    const at = task.last?.at;
    if (!Number.isSafeInteger(at)) continue;
    const seconds = Math.max(0, Math.floor((now - at) / 1000));
    const unit = seconds < 60 ? 1 : seconds < 3600 ? 60_000 : seconds < 86400 ? 3_600_000 : 86_400_000;
    if (unit < finest) finest = unit;
    if (finest === 1) return now;
  }
  return Math.floor(now / finest) * finest;
}

const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
export { plural };

/** Whether a task's owner session is live (session-state.js) or its factory run has jobs running. */
function ownerLive(task, ownerStates) {
  return task.ownerRunningJobs > 0 || isLiveState(ownerStates[task.owner]);
}

/**
 * The Agenda group of a task that is not itself waiting on the operator. A packet whose branch moved needs a fresh build, so it is blocked.
 * Building and review tasks split by whether an agent works them now.
 */
export function agendaGroup(task, ownerStates) {
  if (task.status === "done") return "done";
  if (task.status === "blocked" || (task.review && !task.review.decision && task.review.stale)) return "blocked";
  if (!["building", "review"].includes(task.status)) return "backlog";
  return ownerLive(task, ownerStates) ? "progress" : "stopped";
}

/** How long since a task's last update: "under an hour", then whole hours, then whole days ("7 days"). */
export function staleFor(task, now) {
  const hours = Math.floor(Math.max(0, now - Math.max(task.updated || 0, task.last?.at || 0)) / 3_600_000);
  if (hours < 1) return "under an hour";
  return hours < 24 ? plural(hours, "hour") : plural(Math.floor(hours / 24), "day");
}

/** What a stopped task says about its agent: none, or the owner's state ("Agent idle"; not listed reads offline). */
export function stoppedNote(task, ownerStates, now) {
  const age = staleFor(task, now);
  if (!task.owner) return `No agent · ${age}`;
  const state = ownerStates[task.owner];
  return `Agent ${state ? STATE_LABELS[state].toLowerCase() : "offline"} · ${age}`;
}

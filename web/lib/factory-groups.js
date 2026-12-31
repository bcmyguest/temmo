// The Factory page's Working now and Stopped split: the Tasks page's agenda grouping (task-board.js), so both pages agree.
import { agendaGroup } from "./task-board.js";

const DAY_MS = 86_400_000;
const STOPPED_SHOWN = 3;
const touched = task => Math.max(task.updated || 0, task.last?.at || 0, task.at || 0);

/** {working, stopped} from the board tasks: one whose owner is live, or that Temmo verifies or merges right now, is working. */
export function groupBoard(board, ownerStates) {
  const working = [], stopped = [];
  for (const task of board) (task.live || agendaGroup(task, ownerStates) === "progress" ? working : stopped).push(task);
  return { working, stopped };
}

/**
 * {failed, rest} from the stopped tasks, each {count, shown}, newest update first and at most STOPPED_SHOWN shown. `failed`
 * holds the tasks whose step failed in the last 24 hours; a failure with no time of its own counts from the task's last update.
 */
export function splitStopped(stopped, now) {
  const failed = [], rest = [];
  for (const task of stopped.toSorted((a, b) => touched(b) - touched(a))) (task.failure && now - (task.failedAt || touched(task)) < DAY_MS ? failed : rest).push(task);
  const group = tasks => ({ count: tasks.length, shown: tasks.slice(0, STOPPED_SHOWN) });
  return { failed: group(failed), rest: group(rest) };
}

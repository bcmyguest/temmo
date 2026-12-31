// The Factory page's Working now and Stopped split: the Tasks page's agenda grouping (task-board.js), so both pages agree.
import { agendaGroup } from "./task-board.js";

/** {working, stopped} from the board tasks: a build or review whose owner is live is working, every other open task is stopped. */
export function groupBoard(board, ownerStates) {
  const working = [], stopped = [];
  for (const task of board) (agendaGroup(task, ownerStates) === "progress" ? working : stopped).push(task);
  return { working, stopped };
}

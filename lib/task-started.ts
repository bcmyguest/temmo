// Who built a task last: the open PR cap (lib/factory-pr-cap.ts) lets that owner resume it.
// oxlint-disable-next-line typescript/no-explicit-any -- a stored task record
type Json = any;

/** Notes the owner of a building task as its `started`; called before and after a patch. Returns the task. */
export function markStarted(task: Json): Json {
  if (task?.status === "building" && task.owner) task.started = task.owner;
  return task;
}

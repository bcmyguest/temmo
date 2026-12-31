/** What a start records about its work (docs/threads.md "Purpose"). */
import { openTasks } from "../lib/tasks.ts";
import { startPurpose } from "../lib/thread-purpose.ts";

type StartRequest = { project: string; purpose?: unknown; taskId?: unknown; prompt?: unknown };
type PurposeField = { purpose?: string };

/** `{purpose}` for a new session's record; empty for one that takes over another's work, since its thread has a purpose. */
export function purposeField(request: StartRequest, env: NodeJS.ProcessEnv, continues: boolean): PurposeField {
  if (continues) return {};
  // Only a start that names a task reads the task list.
  const named = request.taskId || /\bTask \S/.test(String(request.prompt ?? ""));
  const purpose = startPurpose(request, named ? openTasks(request.project, env).list() : []);
  return purpose ? { purpose } : {};
}

/**
 * A team thread's shown title (docs/threads.md "Naming"): the title of the task its pattern run builds, else the pattern
 * and the lead's role. The snapshot applies it, so the stored title stays as the sync wrote it and an operator rename wins.
 */

// oxlint-disable-next-line typescript/no-explicit-any -- runs, tasks and threads are JSON from their stores
type Json = any;
type Context = { runs?: Json[]; tasks?: Json[] };

const TITLE_MAX = 200;
const clean = (value: unknown) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, TITLE_MAX);

/** The role a session holds in a run: its instance lists first, then the first-instance map older runs keep. */
function roleIn(run: Json, address: string): string {
  if (!address) return "";
  for (const [role, held] of Object.entries(run?.instances ?? {})) if (Array.isArray(held) && held.includes(address)) return role;
  for (const [role, held] of Object.entries(run?.sessions ?? {})) if (held === address) return role;
  return "";
}

/** The task a run builds: the one whose id equals the run's task field (that field holds the free-text brief, so it matches only when the brief is a task id), else an unfinished task that records the run, else any that does. */
function taskOf(run: Json, id: string, tasks: Json[]): Json {
  const named = run && tasks.find((task) => task?.id === run.task);
  if (named) return named;
  const recorded = tasks.filter((task) => task?.run === id);
  return recorded.find((task) => task.status !== "done") ?? recorded[0];
}

/** A team thread's title, or null to keep the stored one: not a team thread, or neither its run nor a task is known. */
export function teamThreadTitle(thread: Json, { runs = [], tasks = [] }: Context = {}): string | null {
  const id = thread?.patternRun;
  if (typeof id !== "string" || !id) return null;
  const run = runs.find((item) => item?.id === id);
  const task = clean(taskOf(run, id, tasks)?.title);
  if (task) return task;
  if (!run) return null;
  const lead = thread.leadSession || thread.sessions?.[0] || "";
  return [clean(run.pattern || run.definition?.name), roleIn(run, lead)].filter(Boolean).join(" · ") || null;
}

/** The snapshot's threads: each team thread marked team and titled by teamThreadTitle unless the operator renamed it. */
export function withTeamTitles(threads: Json[], context: Context): Json[] {
  return threads.map((thread) => {
    if (!thread?.patternRun) return thread;
    const title = thread.titleSource === "operator" ? null : teamThreadTitle(thread, context);
    return { ...thread, team: true, ...(title ? { title } : {}) };
  });
}

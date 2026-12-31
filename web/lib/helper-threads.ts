// Helper threads (docs/threads.md "Helpers"): a thread with a parent thread shows inside that thread, across projects.
import type { FleetState, FleetThread } from "./fleet-threads.ts";
import type { Thread, ThreadRow } from "./thread-groups.ts";

export type HelperState = FleetState | "failed";
/** One helper as its parent's thread lists it; done when nothing in it is live. */
export type HelperThread = { id: string; project: string; title: string; state: HelperState; at: number; harnesses: string[]; done?: boolean };
/** The thread a helper works for: the first one up its chain. Without a title, no open project holds it. */
export type ParentThread = { id: string; project?: string; title?: string; archived?: boolean };
type ProjectThreads = { project: string; threads: Thread[]; rows: FleetThread[] };
export type LinkedThreads = { threads: Map<string, Thread[]>; fleet: FleetThread[] };
type Placed = { project: string; thread: Thread };

const SHOWN_MAX = 20;
const ORDER: HelperState[] = ["waiting", "failed", "working", "afk", ""];

/** True for a thread that shows inside another one; a pinned thread stands on its own. */
export const isHelper = (thread: Thread): boolean => Boolean(thread.parent) && !thread.pinned;

/** How many of a thread's helpers are in this state. */
export const helpersIn = (thread: Pick<Thread, "helpers">, state: HelperState): number => (thread.helpers || []).filter(helper => helper.state === state).length;

/** The helpers a thread row lists: all but those its session tree already links to. */
export function helperRows(thread: Thread, agents: { id: string; parent?: unknown; gone?: boolean }[], homes?: Map<string, Thread>): HelperThread[] {
  const members = new Set(thread.sessions || []);
  const linked = new Set(agents.filter(agent => !agent.gone && members.has(String(agent.parent)) && !members.has(agent.id)).map(agent => homes?.get(agent.id)?.id));
  return (thread.helpers || []).filter(helper => !linked.has(helper.id));
}

/** The helpers a project's own list keeps apart: those whose parent it does not show, being elsewhere, archived or unknown. */
export function helpersApart(rows: ThreadRow[], threads: Thread[]): ThreadRow[] {
  const shown = new Set(threads.filter(thread => thread.status !== "archived").map(thread => thread.id));
  return rows.filter(row => isHelper(row) && !shown.has(row.parent?.id || "")).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

/** The first thread up a helper's chain; it stops at a pinned thread and at an unknown one, and a loop has none. */
function rootOf(start: Placed, byId: Map<string, Placed>): ParentThread | null {
  const seen = new Set([start.thread.id]);
  let at = start;
  while (at.thread.parentThreadId && !(at !== start && at.thread.pinned)) {
    const id = at.thread.parentThreadId;
    const above = byId.get(id);
    if (!above) return { id };
    if (seen.has(id)) return null;
    seen.add(id);
    at = above;
  }
  if (at === start) return null;
  const { project, thread } = at;
  return { id: thread.id, project, title: thread.title || thread.branch || thread.id, ...(thread.status === "archived" ? { archived: true } : {}) };
}

/**
 * Every project's threads, helpers carrying `parent` and their parents `helpers`, with the fleet rows without the helpers
 * their parent's row stands for. A waiting helper keeps its row, and so does a busy or failed one under a parent
 * with none. A failure counts on the parent until the operator opens the helper or it runs again.
 */
export function linkHelpers(projects: ProjectThreads[]): LinkedThreads {
  const byId = new Map(projects.flatMap(({ project, threads }) => threads.map((thread): [string, Placed] => [thread.id, { project, thread }])));
  const parents = new Map<string, ParentThread>();
  for (const [id, placed] of byId) {
    const parent = placed.thread.parentThreadId ? rootOf(placed, byId) : null;
    if (parent) parents.set(id, parent);
  }
  const folds = (id: string) => parents.has(id) && !byId.get(id)?.thread.pinned;
  const rows = projects.flatMap(item => item.rows);
  const helpers = new Map<string, HelperThread[]>();
  for (const row of rows) {
    if (!folds(row.id)) continue;
    const { id, project, title, at, harnesses, failed, done } = row;
    const parent = parents.get(id)?.id || "";
    helpers.set(parent, [...(helpers.get(parent) || []), { id, project, title, at, harnesses, state: row.state || (failed ? "failed" : ""), ...(done ? { done } : {}) }]);
  }
  for (const list of helpers.values()) list.sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || Number(a.done || false) - Number(b.done || false) || b.at - a.at);
  const failures = new Map<string, number>();
  for (const row of rows) {
    const parent = folds(row.id) && row.failedAt !== undefined ? parents.get(row.id)?.id : undefined;
    if (parent) failures.set(parent, (failures.get(parent) || 0) + 1);
  }
  const threads = new Map(projects.map(({ project, threads: own }) => [project, own.map(thread => {
    const list = helpers.get(thread.id), parent = parents.get(thread.id);
    return list || parent ? { ...thread, ...(parent ? { parent } : {}), ...(list ? { helpers: list.slice(0, SHOWN_MAX), helperCount: list.length } : {}), ...(failures.has(thread.id) ? { helpersFailed: failures.get(thread.id) } : {}) } : thread;
  })]));
  const listed = new Set(rows.map(row => row.id));
  const fleet = rows.flatMap(row => {
    if (folds(row.id)) return row.state === "waiting" || ((row.state || row.failedAt !== undefined) && !listed.has(parents.get(row.id)?.id || "")) ? [{ ...row, unread: false }] : [];
    const busy = !row.state && helpers.get(row.id)?.some(helper => helper.state === "working");
    const helpersFailed = failures.get(row.id);
    return [busy || helpersFailed ? { ...row, ...(busy ? { state: "working" as const } : {}), ...(helpersFailed ? { helpersFailed } : {}) } : row];
  });
  return { threads, fleet };
}

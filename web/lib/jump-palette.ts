// The jump palette: every project's threads ranked by what they need, matched by project, title, branch and #PR.
import { fuzzyScore } from "./fuzzy.js";
import { attentionCount, isCrashed } from "./attention.js";
import { threadStatus } from "./threads.js";
import type { Agent, Thread } from "./thread-groups.js";

// One thread of one project with its sessions and the server's attention count for them (ui.ts jumpRows).
export type JumpRow = { project: string; thread: Thread; sessions: Agent[]; attention: number };
export type JumpGroup = "needs" | "failed" | "done" | "idle";
// The order the palette lists the groups in: the operator's next action first.
export const JUMP_GROUPS: [JumpGroup, string][] = [["needs", "Needs you"], ["failed", "Failed"], ["done", "Done"], ["idle", "Idle"]];

/** One row per thread of a project: its sessions, and the attention count the server's attentionCount gives for them. */
export function jumpRowsOf(project: string, threads: Thread[], agents: Agent[], taskQuestions: { by?: string; owner?: string }[], now: number): JumpRow[] {
  const byId = new Map(agents.map(agent => [agent.id, agent]));
  return threads.map(thread => {
    const sessions = (thread.sessions || []).map(id => byId.get(id)).filter((agent): agent is Agent => Boolean(agent));
    return { project, thread, sessions, attention: attentionCount(sessions, now, taskQuestions) };
  });
}

/** The group a thread is listed in: the server's attention count first, then a crashed session, then finished work, else idle. */
export function jumpGroup(row: JumpRow, now: number): JumpGroup {
  if (row.attention > 0) return "needs";
  if (row.sessions.some(isCrashed)) return "failed";
  const status = threadStatus(row.thread.status, row.sessions, now, (row.thread.sessions || []).length);
  return status === "archived" || status === "settled" ? "done" : "idle";
}

/** How well a query matches a row: 0 for no match. A #123 query matches the thread's PR number; other text matches the project, title or branch. */
export function jumpMatch(query: string, row: JumpRow): number {
  const q = query.trim();
  if (!q) return 1;
  if (q.startsWith("#")) {
    const digits = q.slice(1);
    return (row.thread.prs || []).some(pr => pr.number !== undefined && String(pr.number).startsWith(digits)) && /^\d+$/.test(digits) ? 3 : 0;
  }
  return Math.max(fuzzyScore(q, row.project), fuzzyScore(q, row.thread.title || ""), fuzzyScore(q, row.thread.branch || ""));
}

/** The matching rows, most urgent group first, then the best match, then the most recently updated. */
export function jumpRank(query: string, rows: JumpRow[], now: number, limit = 50): { row: JumpRow; group: JumpGroup }[] {
  const order = new Map(JUMP_GROUPS.map(([id], index) => [id, index]));
  return rows
    .map(row => ({ row, group: jumpGroup(row, now), score: jumpMatch(query, row) }))
    .filter(item => item.score > 0)
    .sort((a, b) => (order.get(a.group) ?? 0) - (order.get(b.group) ?? 0) || b.score - a.score || (b.row.thread.updatedAt || 0) - (a.row.thread.updatedAt || 0))
    .slice(0, limit)
    .map(({ row, group }) => ({ row, group }));
}

// The jump palette: every project's threads ranked by what they need, matched by project, title, branch and #PR.
import { fuzzyScore } from "./fuzzy.js";
import { attentionCount, isCrashed } from "./attention.js";
import { threadStatus } from "./threads.js";
import type { Agent, Thread } from "./thread-groups.js";

export type JumpGroup = "needs" | "failed" | "done" | "idle";
// One thread as the snapshot sends it: what the palette shows and matches, the server's attention count for the thread's
// sessions, and the group worked out from them (ui.ts builds these with jumpRowsOf).
export type JumpRow = { project: string; id: string; title: string; branch?: string; prs: number[]; updatedAt: number; attention: number; group: JumpGroup };
// The order the palette lists the groups in: the operator's next action first.
export const JUMP_GROUPS: [JumpGroup, string][] = [["needs", "Needs you"], ["failed", "Failed"], ["done", "Done"], ["idle", "Idle"]];

/**
 * One row per thread of a project. attention is attentionCount over the thread's own sessions; the group is needs you when
 * that is above 0, then failed for a crashed session, then done for an archived or settled thread, else idle.
 */
export function jumpRowsOf(project: string, threads: Thread[], agents: Agent[], taskQuestions: { by?: string; owner?: string }[], now: number): JumpRow[] {
  const byId = new Map(agents.map(agent => [agent.id, agent]));
  return threads.map(thread => {
    const sessions = (thread.sessions || []).map(id => byId.get(id)).filter((agent): agent is Agent => Boolean(agent));
    const attention = attentionCount(sessions, now, taskQuestions);
    const status = threadStatus(thread.status, sessions, now, (thread.sessions || []).length);
    const group: JumpGroup = attention > 0 ? "needs" : sessions.some(isCrashed) ? "failed" : status === "archived" || status === "settled" ? "done" : "idle";
    const prs = (thread.prs || []).flatMap(pr => typeof pr.number === "number" ? [pr.number] : []);
    return { project, id: thread.id, title: thread.title || "", ...(thread.branch ? { branch: thread.branch } : {}), prs, updatedAt: thread.updatedAt || 0, attention, group };
  });
}

/** How well a query matches a row: 0 for no match. A #123 query matches the thread's PR number; other text matches the project, title or branch. */
export function jumpMatch(query: string, row: JumpRow): number {
  const q = query.trim();
  if (!q) return 1;
  if (q.startsWith("#")) {
    const digits = q.slice(1);
    return /^\d+$/.test(digits) && row.prs.some(number => String(number).startsWith(digits)) ? 3 : 0;
  }
  return Math.max(fuzzyScore(q, row.project), fuzzyScore(q, row.title), fuzzyScore(q, row.branch || ""));
}

/** The matching rows, most urgent group first, then the best match, then the most recently updated. */
export function jumpRank(query: string, rows: JumpRow[], limit = 50): JumpRow[] {
  const order = new Map(JUMP_GROUPS.map(([id], index) => [id, index]));
  return rows
    .map(row => ({ row, score: jumpMatch(query, row) }))
    .filter(item => item.score > 0)
    .sort((a, b) => (order.get(a.row.group) ?? 0) - (order.get(b.row.group) ?? 0) || b.score - a.score || b.row.updatedAt - a.row.updatedAt)
    .slice(0, limit)
    .map(item => item.row);
}

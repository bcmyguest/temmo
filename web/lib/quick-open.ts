// The Cmd-J palette's thread list: every project's threads, ranked for the operator, and what a typed query matches.
import { fuzzyRank } from "./fuzzy.js";

// A thread as the server lists it for the palette: its project, what it is called, and its group (thread-groups.ts).
export type QuickOpenRow = {
  project: string; id: string; title?: string; branch?: string; prs?: { number?: number; state?: string }[];
  group: string; shown?: string; failed?: string; updatedAt?: number;
};

const LIMIT = 50;

/** The empty-query order: needs you (0), failed (1), done (2), then idle or working (3). A pinned thread ranks by its shown status. */
export function quickOpenRank(row: QuickOpenRow): number {
  if (row.group === "waiting") return 0;
  if (row.failed) return 1;
  if (row.group === "settled" || row.shown === "settled") return 2;
  return 3;
}

/** What a row says about its state: its rank's name, or Working for a thread whose session is mid-turn. */
export function quickOpenStatus(row: QuickOpenRow): string {
  const rank = quickOpenRank(row);
  if (rank === 0) return "Needs you";
  if (rank === 1) return "Failed";
  if (rank === 2) return "Done";
  return row.group === "working" || row.shown === "working" ? "Working" : "Idle";
}

/** The palette's rows: archived threads left out; an empty query lists them in rank order, newest first within a rank; a typed query matches the project, title, branch and #PR number. */
export function quickOpenRows(rows: QuickOpenRow[], query: string, limit = LIMIT): QuickOpenRow[] {
  const listed = rows
    .filter(row => row.group !== "archived")
    .sort((a, b) => quickOpenRank(a) - quickOpenRank(b) || (b.updatedAt || 0) - (a.updatedAt || 0));
  if (!query.trim()) return listed.slice(0, limit);
  const fields = (row: QuickOpenRow) => [row.project, row.title, row.branch, ...(row.prs || []).map(pr => pr.number ? "#" + pr.number : "")];
  return fuzzyRank(query, listed, fields, limit);
}

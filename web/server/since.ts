// Home's "Since <time>" card (docs/phone-ui.md): rows built from stored data only -- merged builds, reviews ready to
// land, and sessions the registry marks failed -- since the operator's last Mark seen. No model call, no GitHub call.
import { UNTITLED } from "../../lib/threads.ts";
import { homeSeen, homeSeenFile } from "../../lib/home-seen.ts";
import type { MergedReader } from "./merged-prs.ts";
import { shippedBuilds } from "./shipped.ts";
import { readyReviews } from "./land-reviews.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- task stores, threads and registry records are JSON
type Json = any;

// The card lists the newest rows and folds the rest behind its "N more" line.
export const SINCE_ROWS = 6;
// The rows past SINCE_ROWS that the snapshot sends for "N more", so one card stays small; the rest are counted.
export const SINCE_FOLD_ROWS = 44;

/** One card row. The kind picks the icon and the word; title names the row by its thread or task title. */
export type SinceRow =
  | { kind: "merged"; title: string; project: string; at: number; commit: string; id?: string; url?: string }
  | { kind: "pr"; title: string; project: string; at: number; id: string }
  | { kind: "failed"; title: string; project: string; at: number; session: string; thread?: string };

/** What one project contributes: its task backend, git checkout, threads and registry sessions. */
export type SinceProject = { name: string; tasks?: Json; root?: string; threads?: Json[]; sessions?: Json[]; landable?: boolean };

const titleOf = (thread: Json): string => {
  const title = typeof thread?.title === "string" ? thread.title.trim() : "";
  return title && title !== UNTITLED ? title : "";
};

/** Session address to the name Home gives it: its thread title, else the title of the task it owns; plus the thread id. */
export function sessionNames(projects: { threads?: Json[]; tasks?: Json }[]): Map<string, { title?: string; thread?: string }> {
  const names = new Map<string, { title?: string; thread?: string }>();
  for (const item of projects) {
    for (const thread of item.threads || []) {
      const title = titleOf(thread);
      const id = typeof thread.id === "string" ? thread.id : "";
      if (!title && !id) continue;
      for (const address of [thread.leadSession, ...(Array.isArray(thread.sessions) ? thread.sessions : [])])
        if (address) names.set(address, { ...(title ? { title } : {}), ...(id ? { thread: id } : {}) });
    }
  }
  for (const item of projects) {
    let tasks: Json[] = [];
    try { tasks = item.tasks ? item.tasks.list() : []; } catch { /* an unreadable store names nothing */ }
    for (const task of tasks) {
      const owner = typeof task?.owner === "string" ? task.owner : "";
      const title = typeof task?.title === "string" ? task.title.trim() : "";
      if (owner && title && !names.get(owner)?.title) names.set(owner, { ...names.get(owner), title });
    }
  }
  return names;
}

/** The card's rows since `at`, newest first: merged builds, ready reviews (leaving out `opened`) and failed sessions. */
export function sinceRows(projects: SinceProject[], at: number, opened: Set<string> = new Set(), names = new Map(), merged: MergedReader = () => []): SinceRow[] {
  const rows: SinceRow[] = [];
  for (const item of projects) {
    if (item.tasks && item.root) {
      let doc: Json;
      try { doc = item.tasks.projectBoard ? item.tasks.projectBoard() : { tasks: item.tasks.list() }; } catch { doc = null; }
      if (doc) for (const build of shippedBuilds(doc.tasks, item.name, item.root, at))
        rows.push({ kind: "merged", title: build.title, project: item.name, at: build.at, id: build.id, commit: build.commit });
    }
    // Merged pull requests the checkout's own origin/main log names; a review packet that landed the same commit already rows it.
    const landed = new Set(rows.filter(row => row.kind === "merged").map(row => row.commit));
    for (const pr of merged(item.root, at)) {
      if (landed.has(pr.commit)) continue;
      rows.push({ kind: "merged", title: pr.title, project: item.name, at: pr.at, commit: pr.commit, ...(pr.url ? { url: pr.url } : {}) });
    }
    if (item.landable && item.tasks) {
      try {
        for (const review of readyReviews([{ name: item.name, tasks: item.tasks }], opened))
          if (review.at > at)
            rows.push({ kind: "pr", title: review.title, project: item.name, at: review.at, id: review.id });
      } catch { /* an unreadable store rows nothing */ }
    }
    for (const session of item.sessions || []) {
      // A failure is a session the registry holds offline with a reason, dated by when the runner marked it offline.
      const failed = session && !session.online && typeof session.offlineReason === "string" && session.offlineReason;
      const failedAt = failed ? (typeof session.offlineAt === "number" ? session.offlineAt : Number(session.seenAt) || 0) : 0;
      if (!failed || failedAt <= at) continue;
      const name = names.get(session.id);
      // The name Home's list gives the session: its thread or task title, else the registry's name (the generated
      // fallback when the agent never chose one); the address only when there is no name at all.
      const named = name?.title || (typeof session.name === "string" ? session.name.trim() : "");
      rows.push({ kind: "failed", title: named || session.id, project: item.name, at: failedAt, session: session.id,
        ...(name?.thread ? { thread: name.thread } : {}) });
    }
  }
  return rows.sort((a, b) => b.at - a.at);
}

/**
 * The snapshot's since field: the last Mark seen, the newest rows since it, how many the card folds away (`more`),
 * the folded rows it sends (`folded`, at most SINCE_FOLD_ROWS), how many folded rows are not sent (`cut`), and those by kind (`cutKinds`).
 */
export function sinceCard(projects: SinceProject[], at: number, opened: Set<string> = new Set(), names = sessionNames(projects), merged: MergedReader = () => []) {
  const rows = sinceRows(projects, at, opened, names, merged);
  const folded = rows.slice(SINCE_ROWS, SINCE_ROWS + SINCE_FOLD_ROWS);
  const left = rows.slice(SINCE_ROWS + SINCE_FOLD_ROWS);
  const cutKinds = { pr: 0, failed: 0, merged: 0 };
  for (const row of left) cutKinds[row.kind]++;
  return { at, rows: rows.slice(0, SINCE_ROWS), more: Math.max(0, rows.length - SINCE_ROWS), folded, cut: left.length, cutKinds };
}

/** Stores the operator's mark-seen time for Home's card, on the home-seen action. Only Mark seen moves it. */
export function markHomeSeen(stateDir: string, by: string, at: number): void {
  homeSeen(homeSeenFile(stateDir)).mark(by, at);
}

/** The home-seen action: stores the operator's mark for Home's card, wakes the other browsers' streams, and answers. */
export function homeSeenAction(stateDir: string, by: string | undefined, at: number, broadcast: () => void) {
  markHomeSeen(stateDir, by || "operator", at);
  broadcast();
  return { status: "Marked seen" };
}

/**
 * Home's since field for one snapshot: the shown projects become the card's sources only on Home's view of a
 * not-hosted server; `parts` fills one shown project's checkout, threads and registry sessions from the snapshot.
 */
export function homeSinceField({ shown, project, scope, hosted, stateDir, opened, operator, at, parts, merged }: {
  shown: Json[]; project: Json; scope?: string; hosted: boolean; stateDir: string; opened: Set<string>; operator: string; at: number; merged: MergedReader;
  parts: (item: Json) => { root: string; threads: Json[]; sessions: Json[]; landable: boolean };
}) {
  const sources = scope === "home" && !hosted ? shown.filter(item => !item.failed).map(item => ({ name: item.cfg.project, tasks: item.tasks, ...parts(item) })) : [];
  return sinceField(stateDir, sources, opened, operator, at, merged);
}

/**
 * Home's since field, built for the snapshot: the operator's stored mark, the rows since it, and the thread or task
 * names for Home's agent cards. A first visit stores now and rows nothing, so the card stays absent until a change
 * comes after the mark; no rows, no card. Home's stream makes no model call and no GitHub call.
 *
 * Only the Home view of a not-hosted server passes sources (the snapshot builds them for that view alone), so any
 * other view reads and stores nothing: the mark belongs to the card the operator sees on Home, and nowhere else.
 */
export function sinceField(stateDir: string, sources: SinceProject[], opened: Set<string>, operator: string, at: number, merged: MergedReader = () => []) {
  if (!sources.length) return { since: null, homeNames: null };
  const seenStore = homeSeen(homeSeenFile(stateDir));
  const lastSeen = seenStore.read(operator);
  if (!lastSeen) seenStore.mark(operator, at);
  const homeNames = sources.length ? sessionNames(sources) : null;
  const card = lastSeen && homeNames ? sinceCard(sources, lastSeen, opened, homeNames, merged) : null;
  return { since: card && card.rows.length ? card : null, homeNames };
}

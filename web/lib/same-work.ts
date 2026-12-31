// The open thread already on what a prompt names (docs/threads.md "Reuse"): an exact task, branch, pull request or issue.
import type { OperatorTask, Thread } from "./thread-groups.ts";

export type WorkTask = OperatorTask & { review?: { branch?: string } | null };
type Work = { text: string; threads?: Thread[]; tasks?: WorkTask[]; worktree?: string };
/** A pull request or issue; GitHub numbers both in one series. repo is known for a link. */
type Ref = { number: number; repo?: string };

const LINK = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:pull|issues)\/(\d{1,7})(?!\d)/gi;
const BARE = /(?:(?<![\w/&])#|\b(?:pr|pull request|issue)\s+#?)(\d{1,7})(?![\w-])/gi;
const SHARED = new Set(["main", "master", "HEAD"]);
// Where a title is cut (lib/thread-purpose.ts), so a number at that end may have lost digits.
const CUTS = [60, 200];

function refsIn(text: string): Ref[] {
  const links = [...text.matchAll(LINK)].map(match => ({ repo: match[1].toLowerCase(), number: Number(match[2]), end: match.index + match[0].length }));
  const bare = [...text.replace(LINK, link => " ".repeat(link.length)).matchAll(BARE)].map(match => ({ number: Number(match[1]), end: match.index + match[0].length }));
  return [...links, ...bare].filter(({ end }) => !(end === text.length && CUTS.includes(end)));
}

/** True when the text holds the name as a whole word; a name of one plain word could be any word, so it never counts. */
function names(text: string, name: string | undefined): boolean {
  if (!name || SHARED.has(name) || !/[/_\d-]/.test(name)) return false;
  const word = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\w/.-])(?:origin/)?${word}(?![\\w/-]|\\.\\w)`).test(text);
}

const onTask = (thread: Thread, task: WorkTask): boolean => new RegExp(`^Task ${task.id}(?![\\w-])`).test(thread.title || "")
  || Boolean(task.owner && thread.sessions?.includes(task.owner))
  || Boolean(task.review?.branch && !SHARED.has(task.review.branch) && task.review.branch === thread.branch);

/** The newest open thread already on the task, branch, pull request, issue or worktree a new one names, else undefined. */
export function sameWork({ text, threads = [], tasks = [], worktree = "" }: Work): Thread | undefined {
  const wanted = refsIn(text);
  const named = tasks.filter(task => names(text, task.id));
  const repoOf = (thread: Thread) => (thread.prs || []).flatMap(pr => refsIn(pr.url || "")).find(ref => ref.repo)?.repo;
  const home = threads.map(repoOf).find(Boolean);
  const same = (want: Ref, have: Ref) => want.number === have.number && (!want.repo || want.repo === (have.repo || home));
  const matches = threads.filter(thread => {
    if (thread.status === "archived" || thread.parentThreadId || thread.parent) return false;
    if (worktree && thread.worktree === worktree) return true;
    const prs = thread.prs || [];
    if (names(text, thread.branch) || prs.some(pr => names(text, pr.head)) || named.some(task => onTask(thread, task))) return true;
    const own = [...prs.flatMap(pr => pr.url ? refsIn(pr.url) : pr.number ? [{ number: pr.number }] : []), ...refsIn(thread.title || ""), ...refsIn(thread.purpose || "")];
    return wanted.some(want => own.some(have => same(want, have)));
  });
  return matches.reduce<Thread | undefined>((best, thread) => best && (best.updatedAt || 0) >= (thread.updatedAt || 0) ? best : thread, undefined);
}

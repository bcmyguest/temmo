import type { WorktreePick } from "../../lib/sessions/git-refs.ts";

/** Why this place cannot take the picked base, branch or worktree, or null. OpenShell takes a base; only a named place leaves the sandbox. */
export function pickRefusal(pick: WorktreePick, { where, inThread, mode }: { where: string; inThread: boolean; mode: unknown }): { error: string } | null {
  if (where === "worktree") return null;
  if (where !== "openshell") return { error: "base and branch need place worktree or openshell, worktreePath needs place worktree" };
  if (inThread) return { error: "A start in a thread uses the thread's worktree; drop base and branch" };
  if (pick.worktreePath) return { error: "worktreePath needs place worktree" };
  // A picked base goes to the runner's own sandbox, which has no Ask or Plan start.
  if (mode && mode !== "agent") return { error: "An OpenShell start from a picked base runs in Agent mode only" };
  return null;
}

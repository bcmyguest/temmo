// Where opening a session should land: the Diff panel when its thread has a branch worktree, else subagents when a run is picked.

/** Enough for /api/thread-diff: a branch and its worktree path. */
export function threadHasDiff(thread) {
  return Boolean(thread?.branch && thread?.worktree);
}

/** The thread whose sessions list includes this session address, if any. */
export function threadForSession(threads, session) {
  if (!session || !threads?.length) return undefined;
  return threads.find(item => (item.sessions || []).includes(session));
}

/** Panel tab to open with the session chat; "" means chat only (tab activity). */
export function openSessionTab({ thread, run = "" } = {}) {
  if (threadHasDiff(thread)) return "diff";
  if (run) return "subagents";
  return "";
}

/** Hash selection for navigate when a Home or sidebar card opens a session. */
export function openSessionRoute({ project, harness, session, thread, run = "" }) {
  const tab = openSessionTab({ thread, run });
  return {
    project,
    level: "session",
    harness,
    session,
    ...(tab === "subagents" ? { tab, run } : tab ? { tab } : {}),
  };
}

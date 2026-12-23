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

/** True when the hash names a session but leaves tab out (parseSelection then defaults to activity). */
export function sessionHashOmitsTab(hash = "") {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  return !new URLSearchParams(raw).has("tab");
}

/** Promote to diff when the URL omitted tab and the session's thread can show a diff. */
export function promoteSessionPanelTab({ level, session, subagent, thread, hash }) {
  if (level !== "session" || !session || subagent) return null;
  if (!sessionHashOmitsTab(hash)) return null;
  if (!threadHasDiff(thread)) return null;
  return "diff";
}

/** Console rule: after threads load, open Diff when the hash left tab out. keepClosed: the sheet would cover a phone's chat that is already in use. */
export function applySessionPanelTabPromotion({ ready, keepClosed = false, level, project, selected, currentThread, hash, navigate }) {
  if (!ready || keepClosed) return;
  const tab = promoteSessionPanelTab({ level, session: selected.session, subagent: selected.subagent, thread: currentThread, hash });
  if (!tab || selected.tab === tab) return;
  navigate({ ...selected, project, tab, run: "" });
}

/** Panel tab to open with the session chat; "" means chat only (tab activity). */
export function openSessionTab({ thread, run = "" } = {}) {
  if (run) return "subagents";
  if (threadHasDiff(thread)) return "diff";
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

/**
 * Every session-open path: explicit tab or subagent win; else route by thread, or omit tab for the console rule.
 * @param {{ project: string, harness?: string, session: string, threads?: unknown[], thread?: object, run?: string, subagent?: string, tab?: string }} pick
 */
export function openSessionPick({ project, harness, session, threads, thread, run = "", subagent = "", tab }) {
  const peer = harness || String(session).split("#")[0];
  if (subagent) return { project, level: "session", harness: peer, session, subagent };
  if (tab) return { project, level: "session", harness: peer, session, tab, ...(tab === "subagents" && run ? { run } : {}) };
  const owned = thread ?? threadForSession(threads || [], session);
  const route = openSessionRoute({ project, harness: peer, session, thread: owned, run });
  if (!owned && !run) return { project, level: "session", harness: peer, session };
  return route;
}

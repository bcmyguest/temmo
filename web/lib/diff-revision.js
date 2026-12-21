// What dates a thread's diff: a file-changing tool call finishing in one of its sessions, or one of them ending a turn.
// The newest such activity row is the revision the Diff tab compares against, so the tab refreshes on the activity feed's
// own events and never polls git.
const CHANGES_FILES = /^(edit|multiedit|write|notebookedit|apply_patch|str_replace\w*|create_file|delete_file|bash|shell|exec_command|run_terminal_cmd|run_terminal_command|terminal|execute)$|(^|[_.:/])(edit|write|apply_patch)\w*$/i;

/** The newest file-changing activity of the given sessions as an opaque token, or "" when there is none. */
export function diffRevision(items, sessions) {
  const wanted = new Set(sessions.filter(Boolean));
  let last = null;
  for (const item of items) {
    if (!wanted.has(item.agent)) continue;
    const changed = item.type === "stop" || ((item.type === "tool_result" || item.type === "error") && CHANGES_FILES.test(item.tool || ""));
    if (changed && (!last || (item.time ?? 0) >= (last.time ?? 0))) last = item;
  }
  return last ? [last.time ?? 0, last.agent, last.callId || last.id || last.type].join(":") : "";
}

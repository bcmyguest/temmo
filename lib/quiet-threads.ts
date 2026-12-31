/**
 * Which threads are quiet (docs/threads.md "Closing"): the sidebar's Archive inactive rule (inactiveThreads in
 * web/lib/thread-groups.ts), less a thread whose session, helper or channel did anything within the period. A crash the
 * operator has opened since holds nothing up.
 */
import { inactiveThreads, type Agent, type OperatorTask, type Thread } from "../web/lib/thread-groups.ts";
import { isCrashed } from "../web/lib/attention.js";

/** One project's open threads, session records and tasks, with when a person last opened each thread. */
export type QuietInput = { threads: Thread[]; sessions: Agent[]; tasks: OperatorTask[]; seen?: Map<string, number> };

/** The threads with nothing running, waiting or failed unseen, whose sessions did nothing for idleMs. */
export function quietThreads({ threads, sessions, tasks, seen }: QuietInput, now: number, idleMs: number): Thread[] {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const members = (thread: Thread) => (thread.sessions || []).flatMap((id) => byId.get(id) ?? []);
  return threads.filter((thread) => {
    // The runner rewrites its own records at each restart, so their time says nothing about work.
    if (members(thread).some((session) => session.event !== "owned" && now - (Number(session.seenAt) || 0) <= idleMs)) return false;
    const opened = members(thread).map((session) => (isCrashed(session) && (seen?.get(thread.id) || 0) >= (Number(session.offlineAt) || Infinity) ? { ...session, offlineReason: "" } : session));
    return inactiveThreads([thread], opened, now, tasks, idleMs).length > 0;
  });
}

/** Every thread with a helper that is not quiet, up the whole chain and across projects; a pinned helper stands alone. */
export function parentsOfBusy(projects: QuietInput[], now: number, idleMs: number): Set<string> {
  const byId = new Map(projects.flatMap(({ threads }) => threads.map((thread): [string, Thread] => [thread.id, thread])));
  const held = new Set<string>();
  for (const project of projects) {
    const quiet = new Set(quietThreads(project, now, idleMs));
    for (const thread of project.threads) {
      if (quiet.has(thread) || thread.pinned) continue;
      for (let id = thread.parentThreadId; id && !held.has(id); id = byId.get(id)?.parentThreadId) held.add(id);
    }
  }
  return held;
}

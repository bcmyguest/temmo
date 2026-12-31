/** What keeps a finished thread open until the operator acts (docs/threads.md "Closing"); every way to close reads it here. */
import { isUnread } from "../web/lib/thread-unread.js";
import type { Agent, Thread } from "../web/lib/thread-groups.ts";

export const HOLDS = ["pinned", "watched", "waiting", "unread"] as const;
export type Hold = (typeof HOLDS)[number];

/** Why this thread may not close, or null. agents are the sessions whose runs count as unread; none counts posts alone. */
export function holdOf(thread: Thread, { watched, waiting, agents = [] }: { watched: ReadonlySet<string>; waiting: boolean; agents?: Agent[] }): Hold | null {
  if (thread.pinned) return "pinned";
  if (watched.has(thread.id)) return "watched";
  if (waiting) return "waiting";
  return isUnread(thread, agents) ? "unread" : null;
}

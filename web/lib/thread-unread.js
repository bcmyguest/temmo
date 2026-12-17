// Unread thread rows (docs/threads.md "Unread"): the rule the sidebar rows, the thread groups and the bell share. No imports,
// so the browser bundle uses it too.

/** The bell's count stops at this many; a larger count shows as 99+. */
export const BELL_CAP = 99;

const time = value => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/**
 * The newest of a thread's posts and its sessions' run events; 0 when there is none. A thread's lastPostAt is the newest
 * post another peer wrote (null for the operator's own posts); an agent's lastActivityAt is its newest run event.
 */
export function lastActivityOf(thread, agents = []) {
  const ids = new Set(thread.sessions || []);
  return Math.max(time(thread.lastPostAt), ...agents.filter(agent => ids.has(agent.id)).map(agent => time(agent.lastActivityAt)));
}

/** True when the thread has activity newer than its last-opened time (seenAt), its creation, or the operator's own newest post. */
export function isUnread(thread, agents = []) {
  // The operator's own newest post raises the baseline: what was posted before it reads.
  const floor = Math.max(time(thread.createdAt), time(thread.ownPostAt));
  const seen = typeof thread.seenAt === "number" ? Math.max(thread.seenAt, floor) : floor;
  return lastActivityOf(thread, agents) > seen;
}

/** The bell's count: the unread threads that are not archived. */
export function unreadCount(threads = [], agents = []) {
  return threads.filter(thread => thread.status !== "archived" && isUnread(thread, agents)).length;
}

/** The count as the bell shows it: the number, or 99+ past the cap. */
export function bellBadge(count) {
  return count > BELL_CAP ? BELL_CAP + "+" : String(count);
}

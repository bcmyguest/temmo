// Unread threads in the sidebar: a thread that changed after the operator last opened it. The record is this browser's
// (localStorage), so each browser keeps its own read state; a storage that throws reads as nothing recorded.
export const THREAD_SEEN_KEY = "temmo.threadSeen";

/** The browser's record: thread id to the time the operator last saw it. Anything that is not a number is dropped. */
export function readThreadSeen(storage) {
  let parsed;
  try {
    parsed = JSON.parse(storage?.getItem(THREAD_SEEN_KEY) ?? "null");
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  return Object.fromEntries(Object.entries(parsed).filter(([, at]) => typeof at === "number" && Number.isFinite(at)));
}

/** Keeps the record in this browser; a full or private storage is ignored. */
export function writeThreadSeen(storage, seen) {
  try {
    storage?.setItem(THREAD_SEEN_KEY, JSON.stringify(seen));
  } catch { /* private mode or quota: the sidebar just shows read state until the next open */ }
}

/**
 * When the thread last had agent activity: the latest message or turn of any member session. The thread's own updated_at is
 * not used, because the operator's pin, snooze, rename and move bump it, and those are not news.
 */
export function threadActivityAt(row) {
  return Math.max(0, ...(row?.agents || []).map(agent => Math.max(Number(agent.lastMessageAt) || 0, Number(agent.lastActivityAt) || 0)));
}

/** Each thread with the session cards it lists, matched by address the way the sidebar matches them. */
export function withThreadAgents(threads, agents) {
  const byId = new Map((agents || []).map(agent => [agent.id, agent]));
  return (threads || []).map(thread => ({ ...thread, agents: (thread.sessions || []).map(id => byId.get(id)).filter(Boolean) }));
}

/** Unread: the thread has a record and a member acted after it. No record means it was never sighted here, so it is read. */
export function isThreadUnread(row, seen, openId) {
  if (!row || row.id === openId) return false;
  const at = seen[row.id];
  return at !== undefined && threadActivityAt(row) > at;
}

/**
 * The record after this render: a thread with no record takes its activity time as its first sight, and the open thread
 * takes its latest activity time. Both come from the server's agent timestamps, so a browser clock ahead of the server cannot
 * hide a later reply. Returns the same object when nothing changes, so a React state does not re-render or rewrite storage.
 */
export function markThreadsSeen(seen, rows, openId) {
  let next = seen;
  const set = (id, at) => {
    if (next === seen) next = { ...seen };
    next[id] = at;
  };
  for (const row of rows || []) {
    const at = threadActivityAt(row);
    if (row.id === openId) {
      if (!(seen[row.id] >= at)) set(row.id, at);
    } else if (seen[row.id] === undefined) {
      set(row.id, at);
    }
  }
  return next;
}

/** How many threads the bell counts: unread and not archived. */
export function unreadThreadCount(rows, seen, openId) {
  return (rows || []).filter(row => row.status !== "archived" && isThreadUnread(row, seen, openId)).length;
}

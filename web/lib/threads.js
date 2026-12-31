// Thread helpers shared by the sidebar and its tests: the shown status and the session rows a thread nests.
import { isLive, sessionState } from "./session-state.js";

// An active thread nobody used for this long shows as settled.
const UNUSED_MS = 24 * 60 * 60_000;

/**
 * The shown status: waiting when a session waits on the operator, working when one works, else the stored status. An active
 * thread that lists sessions (listed counts those the server no longer knows) but has none live shows as settled, and so
 * does one nobody used for a day (usedAt): the runner keeps an idle session online for its next message.
 */
export function threadStatus(stored, sessions, now, listed = sessions.length, usedAt = now) {
  const states = sessions.map(session => sessionState(session, now));
  if (states.some(state => state === "waiting")) return "waiting";
  if (states.includes("working")) return "working";
  const status = stored || "active";
  const live = sessions.some(session => !session.gone && (Boolean(session.online) || isLive(session, now)));
  return status === "active" && ((listed > 0 && !live) || (usedAt > 0 && now - usedAt > UNUSED_MS)) ? "settled" : status;
}

/** When the thread, a person's post in it or a session of its own last did anything. */
export function lastUsedAt(thread, sessions) {
  return Math.max(thread.updatedAt || 0, thread.ownPostAt || 0, ...sessions.map(session => Math.max(session.lastActivityAt || 0, session.lastMessageAt || 0)));
}

/** Each listed thread with its session cards and shown status; archived threads stay out unless one of them waits. */
export function threadRows(threads, agents, now) {
  const byId = new Map(agents.map(agent => [agent.id, agent]));
  return (threads || []).flatMap(thread => {
    const sessions = (thread.sessions || []).map(id => byId.get(id)).filter(Boolean);
    const status = threadStatus(thread.status, sessions, now, (thread.sessions || []).length, lastUsedAt(thread, sessions));
    return status === "archived" ? [] : [{ ...thread, status, stored: thread.status, agents: sessions }];
  });
}

// "Tell me when this finishes": a thread is settled when no session in it works or holds for AFK. The server and the menu both read it here.
import { isWorking, sessionState } from "./session-state.js";

export const WORDS = { finished: "Finished", failed: "Failed", question: "Asks you a question" };

/** The words the push says for a settled thread, or null while a session works, holds or the thread has none. */
export function verdictOf(sessions, now) {
  if (!sessions.length) return null;
  const states = sessions.map(session => sessionState(session, now));
  if (sessions.some(session => isWorking(session, now)) || states.includes("afk")) return null;
  if (states.includes("waiting")) return { word: WORDS.question, waiting: true };
  if (states.includes("failed")) return { word: WORDS.failed, waiting: false };
  return { word: WORDS.finished, waiting: false };
}

/** The push keys of the questions and approvals a waiting session holds, as the UI server keys them. */
export function waitingKeys(project, sessions, now) {
  return sessions
    .filter(session => sessionState(session, now) === "waiting")
    .flatMap(session => (session.pending || []).map(item => `${project}:${item.id}`));
}

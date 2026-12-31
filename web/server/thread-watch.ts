/**
 * "Tell me when this finishes": stored requests, checked on a timer, one push each (docs/phone-ui.md).
 * A thread is settled when no session in it works, holds, or waits on a job; the state rules are web/lib/session-state.js.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeState } from "../../lib/state.ts";
import { isWorking, sessionState } from "../lib/session-state.js";

const CHECK_MS = 10_000;
const FILE = "thread-watch.json";

// oxlint-disable-next-line typescript/no-explicit-any -- snapshot agents and threads are JSON from the UI state stream
type Json = any;
/** The stored request: when the operator asked. */
export type Watch = { requestedAt: number };
/** Watches by project, then by thread id. */
export type WatchStore = Record<string, Record<string, Watch>>;
/** What the thread reached: the words the push says, and whether a session waits on the operator. */
export type Verdict = { word: "Finished" | "Failed" | "Asks you a question"; waiting: boolean };

export const WORDS = { finished: "Finished", failed: "Failed", question: "Asks you a question" } as const;

/** The watch file under the state dir. */
export function watchFile(stateDir: string): string {
  return join(stateDir, FILE);
}

/** The stored watches; an unreadable file holds none. */
export function readWatches(file: string): WatchStore {
  try {
    const value = JSON.parse(readFileSync(file, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

function saveWatches(file: string, store: WatchStore): void {
  writeState(file, store);
}

/** Asks for a watch (an existing one keeps its first time) or cancels it; returns whether the thread is watched now. */
export function setWatch(file: string, project: string, thread: string, on: boolean, now: number): boolean {
  const store = readWatches(file);
  const mine = { ...(store[project] || {}) };
  if (on) mine[thread] = mine[thread] || { requestedAt: now };
  else delete mine[thread];
  const next = { ...store, [project]: mine };
  if (!Object.keys(mine).length) delete next[project];
  saveWatches(file, next);
  return on;
}

/** The verdict when the thread is settled, else null: a session that works, holds or is AFK keeps it open. */
export function verdictOf(sessions: Json[], now: number): Verdict | null {
  if (!sessions.length) return null;
  const states = sessions.map(session => sessionState(session, now));
  if (sessions.some(session => isWorking(session, now)) || states.includes("afk")) return null;
  if (states.includes("waiting")) return { word: WORDS.question, waiting: true };
  if (states.includes("failed")) return { word: WORDS.failed, waiting: false };
  return { word: WORDS.finished, waiting: false };
}

/** The push's notification keys of the questions and approvals a waiting session holds, as the UI server keys them. */
export function waitingKeys(project: string, sessions: Json[], now: number): string[] {
  return sessions
    .filter(session => sessionState(session, now) === "waiting")
    .flatMap(session => (session.pending || []).map((item: Json) => `${project}:${item.id}`));
}

/** Checks every stored watch against the project snapshots once; a settled thread is sent and its watch removed. */
export async function checkWatches({ file, snapshotOf, notify, sent, now }: {
  file: string; snapshotOf: (project: string) => Promise<Json>; notify: (key: string, project: string, thread: Json, verdict: Verdict) => Promise<unknown>;
  sent: (key: string) => boolean; now: number;
}): Promise<string[]> {
  const fired: string[] = [];
  for (const [project, threads] of Object.entries(readWatches(file))) {
    const snapshot = await snapshotOf(project).catch(() => null);
    if (!snapshot) continue;
    for (const [thread, watch] of Object.entries(threads)) {
      const row = (snapshot.threads || []).find((item: Json) => item.id === thread);
      if (!row) continue;
      const byId = new Map((snapshot.agents || []).map((agent: Json) => [agent.id, agent]));
      const sessions = (row.sessions || []).map((id: string) => byId.get(id)).filter(Boolean);
      const verdict = verdictOf(sessions, now);
      if (!verdict) continue;
      // A question or approval that already pushed says it; the watch then adds nothing.
      const seen = verdict.waiting && waitingKeys(project, sessions, now).some(sent);
      if (!seen) await notify(`watch:${project}:${thread}:${watch.requestedAt}`, project, row, verdict);
      setWatch(file, project, thread, false, now);
      fired.push(`${project}:${thread}`);
    }
  }
  return fired;
}

/** Starts the timer that runs checkWatches; returns stop. A failing check is logged and the timer goes on. */
export function startThreadWatch(options: Omit<Parameters<typeof checkWatches>[0], "now"> & { interval?: number; now?: () => number; log?: (line: string) => void }) {
  const { interval = CHECK_MS, now = Date.now, log = console.warn, ...rest } = options;
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    checkWatches({ ...rest, now: now() }).catch(err => log(`temmo thread watch: ${(err as Error).message}`)).finally(() => { busy = false; });
  }, interval);
  timer.unref?.();
  return () => clearInterval(timer);
}

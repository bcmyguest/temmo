/**
 * "Tell me when this finishes": stored requests, checked on a timer, one push each (docs/phone-ui.md).
 * A thread is settled when no session in it works, holds, or waits on a job; the state rules are web/lib/session-state.js.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeState } from "../../lib/state.ts";
import { RECENT_MS } from "../lib/session-state.js";
import { verdictOf, waitingKeys } from "../lib/thread-watch-rules.js";

const CHECK_MS = 10_000;
// A thread or sessions the project no longer lists keep the watch this long, in case the store was only unreadable.
const LOST_MS = 7 * 24 * 60 * 60_000;
const FILE = "thread-watch.json";

// oxlint-disable-next-line typescript/no-explicit-any -- snapshot agents and threads are JSON from the UI state stream
type Json = any;
/** The stored request: when the operator asked. */
export type Watch = { requestedAt: number };
/** Watches by project, then by thread id. */
export type WatchStore = Record<string, Record<string, Watch>>;
/** What the thread reached: the words the push says, and whether a session waits on the operator. */
export type Verdict = { word: string; waiting: boolean };

export { verdictOf };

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

/** The threads of a project somebody asked to be told about. */
export const watchedIn = (file: string, project: string): Set<string> => new Set(Object.keys(readWatches(file)[project] || {}));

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

/** Checks every stored watch against the project snapshots once; a settled thread is sent and its watch removed. */
export async function checkWatches({ file, snapshotOf, notify, sentAt, now }: {
  file: string; snapshotOf: (project: string) => Promise<Json>; notify: (key: string, project: string, thread: Json, verdict: Verdict) => Promise<void>;
  sentAt: (key: string) => number; now: number;
}): Promise<string[]> {
  const fired: string[] = [];
  for (const [project, threads] of Object.entries(readWatches(file))) {
    // A project whose state cannot be read has no sessions here: its watches wait, and end after LOST_MS.
    const snapshot = await snapshotOf(project).catch(() => null) || {};
    for (const [thread, watch] of Object.entries(threads)) {
      const row = (snapshot.threads || []).find((item: Json) => item.id === thread);
      const byId = new Map((snapshot.agents || []).map((agent: Json) => [agent.id, agent]));
      const sessions = (row?.sessions || []).map((id: string) => byId.get(id)).filter(Boolean);
      if (!sessions.length) {
        if (now - watch.requestedAt > LOST_MS) setWatch(file, project, thread, false, now);
        continue;
      }
      const verdict = verdictOf(sessions, now);
      if (!verdict) continue;
      // Canceled, or canceled and asked again, while the state was read.
      if (readWatches(file)[project]?.[thread]?.requestedAt !== watch.requestedAt) continue;
      // The question that stopped the thread pushed on its own; one asked before the request, or long before the last work ended, did not say this.
      const stoppedAt = Math.max(0, ...sessions.map((session: Json) => session.lastActivityAt || 0));
      const seen = verdict.waiting && waitingKeys(project, sessions, now).map(sentAt).some((at: number) => at >= watch.requestedAt && at + RECENT_MS >= stoppedAt);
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

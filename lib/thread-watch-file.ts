// The stored "Tell me when this finishes" requests, read by the web server and by the closing sweep.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const FILE = "thread-watch.json";

/** The stored request: when the operator asked. */
export type Watch = { requestedAt: number };
/** Watches by project, then by thread id. */
export type WatchStore = Record<string, Record<string, Watch>>;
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

// The operator's last-opened time per thread (docs/threads.md "Unread"): one JSON file per project, kept per signed-in login
// (the operator name without sign-in), so it survives a restart. A mark only moves forward.
import fs from "node:fs";
import path from "node:path";
import { readJson, updateJson } from "./store.ts";

export const SEEN_FILE = "thread-seen.json";

/** The UI server's view of one project's last-opened times, per operator. */
export type ThreadSeen = {
  read(operator: string): Record<string, number>;
  mark(operator: string, thread: string, at: number): number;
};
type Seen = Record<string, Record<string, number>>;

export function seenFile(stateDir: string, project: string): string {
  return path.join(stateDir, project, SEEN_FILE);
}

/** When anybody last opened each thread, in ms. */
export function newestSeen(file: string): Map<string, number> {
  const newest = new Map<string, number>();
  for (const opened of Object.values(readJson<Seen>(file) ?? {})) {
    for (const [thread, at] of Object.entries(opened ?? {})) newest.set(thread, Math.max(newest.get(thread) ?? 0, Number(at) || 0));
  }
  return newest;
}

/** Last-opened times per operator, thread id to ms; mark keeps the newest time it has been given and returns it. */
export function threadSeen(file: string): ThreadSeen {
  return {
    read: operator => readJson<Seen>(file)?.[operator] ?? {},
    mark(operator, thread, at) {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      const next = updateJson<Seen>(file, current => {
        const all = current && typeof current === "object" ? current : {};
        const mine = all[operator] ?? {};
        return { ...all, [operator]: { ...mine, [thread]: Math.max(mine[thread] ?? 0, at) } };
      });
      return next[operator][thread];
    },
  };
}

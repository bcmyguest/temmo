// The operator's last "Mark seen" on Home (docs/phone-ui.md "Since you last looked"): one JSON file in the state dir,
// beside the per-project thread-seen files, kept per signed-in login (the operator name without sign-in). Only the
// card's Mark seen moves it; a mark never goes back.
import fs from "node:fs";
import path from "node:path";
import { readJson, updateJson } from "./store.ts";

export const HOME_SEEN_FILE = "home-seen.json";

/** The UI server's view of the last-seen time per operator. */
export type HomeSeen = {
  read(operator: string): number;
  mark(operator: string, at: number): number;
};
type Seen = Record<string, number>;

export function homeSeenFile(dir: string): string {
  return path.join(dir, HOME_SEEN_FILE);
}

/** Last-seen times per operator, operator to ms; mark keeps the newest time it has been given and returns it. */
export function homeSeen(file: string): HomeSeen {
  return {
    read: operator => readJson<Seen>(file)?.[operator] ?? 0,
    mark(operator, at) {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      const next = updateJson<Seen>(file, current => {
        const all = current && typeof current === "object" ? current : {};
        return { ...all, [operator]: Math.max(all[operator] ?? 0, at) };
      });
      return next[operator];
    },
  };
}

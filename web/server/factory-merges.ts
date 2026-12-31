// The PRs a project merged in the last seven days, for the Factory page's landed counts: one GitHub read, kept for five
// minutes. A read answers at once from the last list; an old one is read again behind it.
import { WEEK_MS, type MergedPrs } from "../../lib/factory-home.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- the project record comes from ui.ts
type Json = any;
/** What the page counts: `from` says why the count may be low. */
export type Merges = { prs: MergedPrs["prs"]; from?: "tasks" | "capped"; refreshing: boolean };
export type ReadMerged = (cfg: Json, since: number) => Promise<MergedPrs>;

export const MERGES_FRESH_MS = 5 * 60_000;
// A list older than this misses merges, so the page says that it counts tasks only.
export const MERGES_KEPT_MS = 60 * 60_000;

type Entry = { asked: number; running: boolean; list?: MergedPrs & { at: number } };
/** Remembers each project's merged PRs. A failed read keeps the last list and waits as long as a good one. */
export function createFactoryMerges(readMerged: ReadMerged) {
  const entries = new Map<string, Entry>();
  return (cfg: Json, now: number): Merges => {
    const entry = entries.get(cfg.project) ?? { asked: -Infinity, running: false };
    entries.set(cfg.project, entry);
    if (!entry.running && now - entry.asked >= MERGES_FRESH_MS) {
      Object.assign(entry, { asked: now, running: true });
      void readMerged(cfg, now - WEEK_MS).then(list => { entry.list = { ...list, at: now }; }, () => { /* the last list stays */ }).finally(() => { entry.running = false; });
    }
    const list = entry.list && now - entry.list.at < MERGES_KEPT_MS ? entry.list : undefined;
    const from = !list ? "tasks" : list.capped ? "capped" : undefined;
    return { prs: list?.prs ?? [], ...(from ? { from } : {}), refreshing: !list && entry.running };
  };
}

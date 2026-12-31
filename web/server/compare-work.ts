// Reads what each finished attempt changed, from git (lib/attempt-work.ts). A commit never changes, so its diff is kept by its sha.
import { attemptWork, sizeOf, type WorkSource } from "../../lib/attempt-work.ts";
import { attemptRecord } from "../../lib/comparison.ts";
import { listOwned } from "../../lib/sessions/registry.ts";
import type { AttemptWork, Comparison } from "../lib/compare.ts";
import type { CompareProject } from "./compare-start.ts";

const KEPT = 24;

export type ReadWork = AttemptWork & { diff: string };
export type WorkReader = (project: CompareProject, comparison: Pick<Comparison, "thread" | "base" | "attempts">, ns: number[]) => Promise<ReadWork[]>;

export function workReader({ env, rootOf }: { env: NodeJS.ProcessEnv; rootOf: (project: CompareProject) => string }): WorkReader {
  const kept = new Map<string, Omit<ReadWork, "n">>();

  async function read(source: WorkSource, base: string): Promise<Omit<ReadWork, "n">> {
    const { commit, diff } = await attemptWork(base, source, (sha) => kept.get(base + sha)?.diff);
    const held = kept.get(base + commit);
    if (held && !source.host) return held;
    const work = { commit, diff, ...sizeOf(diff) };
    if (!source.host) kept.set(base + commit, work);
    for (const key of kept.keys()) { if (kept.size <= KEPT) break; kept.delete(key); }
    return work;
  }

  return async (project, comparison, ns) => {
    const owned = listOwned(project.cfg);
    const root = rootOf(project);
    return Promise.all(comparison.attempts.filter((row) => ns.includes(row.n)).map(async (row): Promise<ReadWork> => {
      const record = attemptRecord(owned, { of: comparison.thread, n: row.n });
      try {
        if (!record) throw new Error("Its session is no longer on record");
        return { n: row.n, ...await read({ root, cwd: String(record.cwd), label: String(record.label), branch: row.branch, host: record.place !== "openshell", env }, comparison.base) };
      } catch (error) {
        return { n: row.n, commit: "", diff: "", files: [], added: 0, removed: 0, newTests: 0, testFiles: 0, checkFiles: [], error: (error as Error).message };
      }
    }));
  };
}

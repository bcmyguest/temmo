// Pattern runs a role of which is being started now, for auto-deploy: a restart in that moment cuts the start
// (docs/deploy-drain.md). Read from the run files, so the deploy needs no answer from the runner.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { stateDir } from "./config.ts";

/** A start older than this is stuck and holds no update. */
export const STARTING_MAX_MS = 10 * 60_000;

type Token = { role: string; index: number };
type RunFile = {
  id: string; status?: string; runner?: boolean; live?: Token[]; startedAt?: number; restartedAt?: number;
  sessions?: Record<string, string>; instances?: Record<string, string[]>; handoffs?: Array<{ at?: number }>;
};

const ls = (dir: string): string[] => { try { return readdirSync(dir); } catch { return []; } };

function starting(run: RunFile, now: number): boolean {
  if (run.status !== "running" || !run.runner) return false;
  const since = Math.max(run.startedAt ?? 0, run.restartedAt ?? 0, run.handoffs?.at(-1)?.at ?? 0);
  if (now - since >= STARTING_MAX_MS) return false;
  return (run.live ?? []).some(({ role, index }) => !(run.instances?.[role]?.[index] || (index === 0 && run.sessions?.[role])));
}

/** Ids of the running runs with a live role that has no session yet, in every project. */
export function startingRuns(env: NodeJS.ProcessEnv, now = Date.now()): string[] {
  const root = join(stateDir(env), "runner", "pattern-runs");
  const ids: string[] = [];
  for (const project of ls(root)) {
    for (const name of ls(join(root, project))) {
      if (!name.endsWith(".json")) continue;
      try {
        const run = JSON.parse(readFileSync(join(root, project, name), "utf8")) as RunFile;
        if (starting(run, now)) ids.push(run.id);
      } catch { /* a file being replaced or unreadable holds nothing */ }
    }
  }
  return ids;
}

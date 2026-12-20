/**
 * `temmo land sweep`: the merge half of the factory's sweep, reachable with the factory switch off.
 *
 * Before this, `mergeSweep` had exactly one caller, `factoryTick`, which returns "skipped: factory is off" before it
 * reaches the sweep. So the switch that stops new work being started also stopped finished work being landed: an
 * approved green PR had no path to main, and `land request`/`land finish` both stop at "open a PR" (measured
 * 2026-12-20).
 *
 * No hand-back is wired: a hand-back needs a lane to hand to, and with the factory off no lane runs. Whether the
 * sweep acts or only reports still follows the repo's own merge policy (.temmo/factory/merge-policy.json).
 */
import type { LandRun } from "./land.ts";
import { mergeSweep } from "./merge-sweep.ts";
import { runStatus } from "./pattern-runs.ts";
import { openTasks } from "./tasks.ts";

type Writer = { write: (text: string) => void };
/** The fields the sweep needs of a config: its project, and what `runStatus` reads. */
export type SweepCfg = { project?: string; peer?: string; session?: string };

/** Runs one sweep and writes a line per PR it acted on; returns the process exit code. */
export async function landSweep({ out, err, run, cwd, env, cfg }: {
  out: Writer; err: Writer; run: LandRun; cwd: string; env: NodeJS.ProcessEnv; cfg: SweepCfg;
}): Promise<number> {
  try {
    // runOf: a pattern run file, or undefined when it is missing or unreadable, so its PR has no trusted reviewer.
    const actions = await mergeSweep({
      cwd, tasks: openTasks(cfg.project || "", env), run, by: "land-sweep",
      runOf: (id: string) => { try { return runStatus(cfg as Parameters<typeof runStatus>[0], id); } catch { return undefined; } },
    });
    if (!actions.length) out.write("sweep: nothing to merge\n");
    for (const item of actions) out.write(`sweep: #${item.pr} ${item.action}${item.task ? ` (${item.task})` : ""}: ${item.detail}\n`);
    return 0;
  } catch (error) {
    err.write(`temmo: land sweep: ${(error as Error).message}\n`);
    return 1;
  }
}

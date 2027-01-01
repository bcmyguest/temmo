// The factory control's status: the state, runs in flight against the cap, runs today against the ceiling, the next
// window change. Runs are counted from the pattern run files, which nothing prunes, so no counter is kept.
import { concurrencyLimits } from "./concurrency.ts";
import { dayOf, hostTimeZone, readFactoryPlan, windowAt, type FactoryPlan, type PlanConfig } from "./factory-plan.ts";
import { factoryState, type FactoryState } from "./factory-switch.ts";
import { listRuns } from "./pattern-runs.ts";
import type { Cfg } from "./messaging.ts";

type RunRecord = { pattern?: string; parent?: unknown; status?: string; startedAt?: number; neverStarted?: boolean };
export type FactoryStatus = FactoryState & {
  runs: { inFlight: number; cap: number };
  /** Feature lanes the next factory run starts with. */
  lanes: number;
  /** ceiling is null when unset; resetsAt is when the count starts again. */
  today: { runs: number; ceiling: number | null; resetsAt: number };
  plan: FactoryPlan | null;
  timeZone: string;
  /** Scheduled only: when the window next opens or closes, null when it never changes. */
  changesAt?: number | null;
};

const factoryRuns = (runs: RunRecord[]) => runs.filter((run) => run.pattern === "factory" && !run.parent);

/** Factory runs started in the plan's calendar day, failed ones included; a start a restart cut before any session opened is not. */
export function runsToday(runs: RunRecord[], timeZone: string, now: number): number {
  const { start, end } = dayOf(now, timeZone);
  return factoryRuns(runs).filter(({ startedAt = 0, neverStarted }) => !neverStarted && startedAt >= start && startedAt < end).length;
}

/** Why the daily ceiling starts no further run now, or "" when it allows one. An unreadable plan allows none. */
export function ceilingHold(cfg: Cfg & PlanConfig, now = Date.now()): string {
  let plan: FactoryPlan | null;
  try { plan = readFactoryPlan(cfg); } catch (error) { return `skipped: factory plan unreadable, no run starts: ${(error as Error).message}`; }
  if (!plan?.runsPerDay) return "";
  const started = runsToday(listRuns(cfg), plan.timeZone, now);
  if (started < plan.runsPerDay) return "";
  return `skipped: ${started} factory runs started today, the daily ceiling is ${plan.runsPerDay}; next start after ${new Date(dayOf(now, plan.timeZone).end).toISOString()}`;
}

export function factoryStatus(cfg: Cfg & PlanConfig, { env = process.env, now = Date.now(), runs = listRuns(cfg), state = factoryState(cfg, env, now) }: { env?: NodeJS.ProcessEnv; now?: number; runs?: RunRecord[]; state?: FactoryState } = {}): FactoryStatus {
  let plan: FactoryPlan | null = null;
  let problem = state.problem;
  try { plan = readFactoryPlan(cfg); } catch (error) { problem ??= (error as Error).message; }
  const timeZone = plan?.timeZone ?? hostTimeZone();
  const { factoryRuns: cap, lanes } = concurrencyLimits(env);
  return {
    ...state, ...(problem ? { problem } : {}),
    runs: { inFlight: factoryRuns(runs).filter(({ status }) => status === "running" || status === "suspended").length, cap },
    lanes,
    today: { runs: runsToday(runs, timeZone, now), ceiling: plan?.runsPerDay ?? null, resetsAt: dayOf(now, timeZone).end },
    plan, timeZone,
    ...(state.state === "scheduled" && plan?.window ? { changesAt: windowAt(plan.window, plan.timeZone, now).until } : {}),
  };
}

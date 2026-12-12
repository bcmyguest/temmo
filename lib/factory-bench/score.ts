/**
 * Scores one benchmark attempt: merge outcome, review rounds and escalations from the replay, and the cost of the
 * attempt's turns from the token records (lib/turn-usage.ts). An attempt is matched on its run and task, so records
 * from another task in the same file are left out. A turn without usage is a turn but no cost; a turn with usage and no
 * price makes the attempt's cost unknown (null), not zero.
 */
import { sumUsage, type TurnUsage } from "../turn-usage.ts";

export interface Attempt { task: string; arm: string; rep: number; run: string; merged: boolean; reviewRounds: number; escalations: number }
export interface Scored extends Attempt { usd: number | null; turns: number; withUsage: number; unpriced: number }
export interface ArmSummary {
  attempts: number;
  merged: number;
  mergeRate: number;
  meanReviewRounds: number;
  escalations: number;
  usd: number | null;
  costPerMerge: number | null;
}

export function scoreAttempt(attempt: Attempt, records: TurnUsage[]): Scored {
  const mine = records.filter((r) => r.run === attempt.run && r.node === attempt.task);
  const totals = sumUsage(mine).byRun.get(attempt.run);
  const unpriced = totals?.unpriced ?? 0;
  return {
    ...attempt,
    usd: totals && unpriced === 0 ? totals.usd : null,
    turns: totals?.turns ?? 0,
    withUsage: totals?.withUsage ?? 0,
    unpriced,
  };
}

/** Total cost of the attempts divided by the merged ones; null when none merged or any attempt's cost is unknown. */
export function costPerMerge(attempts: Array<{ usd: number | null; merged: boolean }>): number | null {
  const merged = attempts.filter((a) => a.merged).length;
  if (!merged || attempts.some((a) => a.usd === null)) return null;
  return attempts.reduce((sum, a) => sum + (a.usd ?? 0), 0) / merged;
}

export function summarizeArm(attempts: Array<{ merged: boolean; reviewRounds: number; escalations: number; usd: number | null }>): ArmSummary {
  const n = attempts.length;
  const merged = attempts.filter((a) => a.merged).length;
  const priced = attempts.every((a) => a.usd !== null);
  return {
    attempts: n,
    merged,
    mergeRate: n ? merged / n : 0,
    meanReviewRounds: n ? attempts.reduce((s, a) => s + a.reviewRounds, 0) / n : 0,
    escalations: attempts.reduce((s, a) => s + a.escalations, 0),
    usd: priced ? attempts.reduce((s, a) => s + (a.usd ?? 0), 0) : null,
    costPerMerge: costPerMerge(attempts),
  };
}

/**
 * Scores one benchmark attempt: merge outcome, review rounds and escalations from the replay, and the cost of the
 * attempt's turns from the token records the runner wrote (lib/turn-usage.ts). A turn without usage is counted as a
 * turn but not as zero cost.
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
  usd: number;
  costPerMerge: number | null;
}

export function scoreAttempt(attempt: Attempt, records: TurnUsage[]): Scored {
  const totals = sumUsage(records.filter((r) => r.run === attempt.run)).byRun.get(attempt.run);
  return {
    ...attempt,
    usd: totals?.usd ?? null,
    turns: totals?.turns ?? 0,
    withUsage: totals?.withUsage ?? 0,
    unpriced: totals?.unpriced ?? 0,
  };
}

/** Total cost of the attempts divided by the merged ones; null when none merged. */
export function costPerMerge(attempts: Array<{ usd: number | null; merged: boolean }>): number | null {
  const merged = attempts.filter((a) => a.merged).length;
  if (!merged) return null;
  return attempts.reduce((sum, a) => sum + (a.usd ?? 0), 0) / merged;
}

export function summarizeArm(attempts: Array<{ merged: boolean; reviewRounds: number; escalations: number; usd: number | null }>): ArmSummary {
  const n = attempts.length;
  const merged = attempts.filter((a) => a.merged).length;
  return {
    attempts: n,
    merged,
    mergeRate: n ? merged / n : 0,
    meanReviewRounds: n ? attempts.reduce((s, a) => s + a.reviewRounds, 0) / n : 0,
    escalations: attempts.reduce((s, a) => s + a.escalations, 0),
    usd: attempts.reduce((s, a) => s + (a.usd ?? 0), 0),
    costPerMerge: costPerMerge(attempts),
  };
}

// Forge landing: a provider merges an approved PR once its checks are green and the risk floor allows it.
// The GitHub provider turns on auto-merge pinned to the approved head (docs/adr/0005-forge-auto-merge.md).
import { checkState, type LandRun } from "./land.ts";

export const FORGE_FLAG = "TEMMO_FORGE_AUTO_MERGE";
// Only these risk levels may auto-merge; an unknown level is refused, so a missing risk record never merges.
export const AUTO_MERGE_RISK = ["low", "medium"];

export type ForgePr = { number: number; headSha: string; approved: boolean; risk?: string; checks: Record<string, unknown>[] };
export type Verdict = { merge: true } | { merge: false; reason: string };
export type Landed = { action: "auto-merge"; detail: string } | { action: "refused"; reason: string };

/** A code forge that can enable auto-merge on one PR. Each provider refuses nothing itself; verdict and landPr decide. */
export interface Forge {
  name: string;
  autoMerge(pr: ForgePr): Promise<string>;
}

/** The flag is read from the environment and is off unless it is exactly "1". */
export function forgeEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[FORGE_FLAG] === "1";
}

/** Checks in this order: the flag, the approval of this head, the risk level, then green checks on this head. */
export function verdict(pr: ForgePr, enabled: boolean): Verdict {
  if (!enabled) return { merge: false, reason: `${FORGE_FLAG} is off` };
  if (!pr.approved) return { merge: false, reason: "the PR head is not approved" };
  if (!pr.risk) return { merge: false, reason: "risk is unknown" };
  if (!AUTO_MERGE_RISK.includes(pr.risk)) return { merge: false, reason: `risk ${pr.risk} may not auto-merge` };
  const checks = checkState(pr.checks);
  if (checks !== "success") return { merge: false, reason: `checks ${checks}` };
  return { merge: true };
}

/** Enables auto-merge on a PR the verdict allows; a refused PR makes no forge call. */
export async function landPr(forge: Forge, pr: ForgePr, enabled: boolean): Promise<Landed> {
  const decision = verdict(pr, enabled);
  if (!decision.merge) return { action: "refused", reason: decision.reason };
  return { action: "auto-merge", detail: await forge.autoMerge(pr) };
}

const lastLine = (text: unknown): string => String(text ?? "").trim().split("\n").pop() ?? "";

/** GitHub: gh pr merge --auto --rebase, pinned with --match-head-commit so a head that moved is not merged. */
export function githubForge(run: LandRun, cwd: string): Forge {
  return {
    name: "github",
    async autoMerge(pr) {
      const result = await run("gh", ["pr", "merge", String(pr.number), "--auto", "--rebase", "--match-head-commit", pr.headSha], { cwd, encoding: "utf8" });
      if (result.status !== 0) throw new Error(`gh pr merge #${pr.number} failed: ${lastLine(result.stderr) || `exit ${result.status}`}`);
      return String(result.stdout).trim();
    },
  };
}

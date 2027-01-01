// Forge landing: a provider merges an approved PR once its checks are green and the risk floor allows it.
// The GitHub provider turns on auto-merge pinned to the approved head (docs/adr/0005-forge-auto-merge.md).
import { autoDefaults } from "./config.ts";
import { checkState, type LandRun } from "./land.ts";
import type { MergeAsk } from "./factory-home.ts";
import { gateMerge, LandRefused, trackMerge, type GateOptions } from "./merge-gate.ts";

export const FORGE_FLAG = "TEMMO_FORGE_AUTO_MERGE";
// Only these risk levels may auto-merge; an unknown level is refused, so a missing risk record never merges.
export const AUTO_MERGE_RISK = ["low", "medium"];

export type ForgePr = { number: number; headSha: string; approved: boolean; /** The Merge question in Decisions decides this PR, and how it stands. */ ask?: MergeAsk; risk?: string; checks: Record<string, unknown>[] };
export type Verdict = { merge: true } | { merge: false; reason: string };
export type Landed = { action: "auto-merge"; detail: string } | { action: "refused"; reason: string };

/** A code forge that can enable auto-merge on one PR. Each provider refuses nothing itself; verdict and landPr decide. */
export interface Forge {
  name: string;
  autoMerge(pr: ForgePr): Promise<string>;
  /** Merge now, without waiting for checks, still pinned to the head the operator looked at. */
  mergeNow(pr: ForgePr): Promise<string>;
}

/** Whether TEMMO_FORGE_AUTO_MERGE decides, so the switch in the app cannot (an empty value counts as unset). */
export const forgeFixed = (env: NodeJS.ProcessEnv = process.env): boolean => Boolean(env[FORGE_FLAG]);

/** TEMMO_FORGE_AUTO_MERGE when set ("1" is on, anything else off), else defaults.json autoMerge, the switch in the app; off by default. */
export function forgeEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (forgeFixed(env)) return env[FORGE_FLAG] === "1";
  // An environment that names no home has no operator settings to read.
  return Boolean(env.HOME || env.XDG_CONFIG_HOME) && autoDefaults(env)?.autoMerge === true;
}

const ASKED: Record<MergeAsk, string> = { waiting: "your answer to Merge in Decisions is needed", hold: "you answered Hold in Decisions", merge: "you answered Merge in Decisions, and the factory merges it" };

const approvalRefusals = (pr: ForgePr): string[] => !pr.approved ? ["the PR head is not approved"] : pr.ask ? [ASKED[pr.ask]] : [];

function checkRefusals(pr: ForgePr): string[] {
  const checks = checkState(pr.checks);
  return checks === "success" ? [] : [`checks ${checks}`];
}

function riskRefusals(pr: ForgePr): string[] {
  if (!pr.risk) return ["risk is unknown"];
  return AUTO_MERGE_RISK.includes(pr.risk) ? [] : [`risk ${pr.risk} may not auto-merge`];
}

/** Every reason auto-merge is refused, in this order: the flag, the approval of this head, the risk level, then green checks on this head. */
export function autoRefusals(pr: ForgePr, enabled: boolean): string[] {
  // The reasons are shown verbatim on the phone, so they name the setting an operator can change, never the env var.
  return [...(enabled ? [] : ["auto-merge is off (separate from auto-deploy)"]), ...approvalRefusals(pr), ...riskRefusals(pr), ...checkRefusals(pr)];
}

/** Every reason a direct merge is refused. The operator's click stands in for the risk level and the flag. */
export function directRefusals(pr: ForgePr): string[] {
  return [...approvalRefusals(pr), ...checkRefusals(pr)];
}

/** The auto-merge decision, with the first reason that refuses it. */
export function verdict(pr: ForgePr, enabled: boolean): Verdict {
  const [reason] = autoRefusals(pr, enabled);
  return reason ? { merge: false, reason } : { merge: true };
}

/** Enables auto-merge on a PR the verdict allows; a refused PR makes no forge call. */
export async function landPr(forge: Forge, pr: ForgePr, enabled: boolean): Promise<Landed> {
  const decision = verdict(pr, enabled);
  if (!decision.merge) return { action: "refused", reason: decision.reason };
  try {
    return { action: "auto-merge", detail: await forge.autoMerge(pr) };
  } catch (error) {
    // The harness gate refused (high risk, not ready, or it failed): a refusal, not an error, and no merge was enabled.
    if (error instanceof LandRefused) return { action: "refused", reason: error.message };
    throw error;
  }
}

const lastLine = (text: unknown): string => String(text ?? "").trim().split("\n").pop() ?? "";

/** GitHub: the harness gate, then gh pr merge --auto --rebase, pinned with --match-head-commit so a head that moved is not merged. */
export function githubForge(run: LandRun, cwd: string, gate: GateOptions = {}): Forge {
  return {
    name: "github",
    async autoMerge(pr) {
      // The gate runs before --auto is set: a refused gate enables nothing on the forge.
      await gateMerge(run, cwd, pr.number, pr.headSha, gate);
      const result = await run("gh", ["pr", "merge", String(pr.number), "--auto", "--rebase", "--match-head-commit", pr.headSha], { cwd, encoding: "utf8" });
      if (result.status !== 0) throw new Error(`gh pr merge #${pr.number} failed: ${lastLine(result.stderr) || `exit ${result.status}`}`);
      return String(result.stdout).trim();
    },
    // Merge now. The operator clicked, so no auto-merge waits for checks; the head pin stays, so a PR that moved since it
    // was read is refused by gh rather than merged unseen.
    async mergeNow(pr) {
      const result = await trackMerge(gate.book, pr.number, pr.headSha, () => run("gh", ["pr", "merge", String(pr.number), "--rebase", "--match-head-commit", pr.headSha], { cwd, encoding: "utf8" }));
      if (result.status !== 0) throw new Error(`gh pr merge #${pr.number} failed: ${lastLine(result.stderr) || `exit ${result.status}`}`);
      return String(result.stdout).trim();
    },
  };
}

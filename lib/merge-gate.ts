// The harness gate every merge path runs before it merges: mergePr (lib/land.ts), the merge sweep
// (lib/merge-sweep.ts) and the forge provider (lib/forge.ts). One helper, so the paths cannot disagree.
// `harness gate <pr> --sha <head>` exits 0 merge, 10 operator (high risk), 20 wait, anything else an error.
// Every failure to read that answer refuses: a gate that did not run, was killed, or named another head.
import { join } from "node:path";
import type { LandRun } from "./land.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- the gate prints JSON
type Json = any;

export class LandRefused extends Error {}

/** The harness gate's answer for one PR at one head: merge (low or medium risk), operator (high) or wait (not ready). */
export type GateAnswer = { action: "merge" | "operator" | "wait"; reason: string };
export type GateOptions = {
  /** The operator answered Merge to the high-risk ask for this head: merge it despite the high risk. */
  operatorMerge?: boolean;
  /** Receives the ask ("Merge #N? risk high: ...") before a high-risk PR is refused, so the caller can block its task on it. */
  hold?: (question: string) => Promise<void>;
};
/** The harness CLI in the host checkout. */
const HARNESS_BIN = join("harness-core", "bin", "harness.mjs");

/** Runs `harness gate <pr> --sha <head>`; a head the gate did not look at, and any error, refuse (fail closed). */
export async function harnessGate(run: LandRun, cwd: string, number: number, headSha: string): Promise<GateAnswer> {
  const result = await run(process.execPath, [join(cwd, HARNESS_BIN), "gate", String(number), "--sha", headSha, "--json"], { cwd, encoding: "utf8" })
    .catch((err: Error) => { throw new LandRefused(`#${number} harness gate did not run: ${err.message}`); });
  const answer = parseGateJson(result.stdout);
  if (answer?.sha !== undefined && answer.sha !== headSha) throw new LandRefused(`#${number} moved after you looked; reload and check its checks`);
  if (result.status === 0) return { action: "merge", reason: String(answer?.reason ?? "") };
  if (result.status === 10) return { action: "operator", reason: String(answer?.reason ?? "high risk waits for the operator") };
  if (result.status === 20) return { action: "wait", reason: String(answer?.reason ?? "not ready") };
  const why = String(result.stderr ?? "").trim().split("\n")[0] || answer?.reason || `exit ${result.status ?? "by signal"}`;
  throw new LandRefused(`#${number} harness gate failed: ${why}`);
}

function parseGateJson(stdout: unknown): Json | undefined {
  try {
    const value = JSON.parse(String(stdout ?? ""));
    return value && typeof value === "object" ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The gate's decision before a merge of PR number at headSha: returns the answer when it allows the merge. A wait refuses;
 * high risk refuses too, after hold has asked the operator, unless operatorMerge says they answered Merge for this head.
 */
export async function gateMerge(run: LandRun, cwd: string, number: number, headSha: string, { operatorMerge = false, hold }: GateOptions = {}): Promise<GateAnswer> {
  const gate = await harnessGate(run, cwd, number, headSha);
  if (gate.action === "wait") throw new LandRefused(`#${number} is not ready to merge: ${gate.reason}`);
  if (gate.action === "operator" && !operatorMerge) {
    await hold?.(`Merge #${number}? risk high: ${gate.reason}`);
    throw new LandRefused(`#${number} is high risk and waits for the operator: ${gate.reason}`);
  }
  return gate;
}

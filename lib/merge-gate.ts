// The harness gate every merge path runs before it merges: mergePr (lib/land.ts), the merge sweep
// (lib/merge-sweep.ts) and the forge provider (lib/forge.ts). One helper, so the paths cannot disagree.
// `harness gate <pr> --sha <head>` exits 0 merge, 10 operator (high risk), 20 wait, anything else an error.
// Every failure to read that answer refuses: a gate that did not run, was killed, or named another head.
import { fileURLToPath } from "node:url";
import type { LandRun } from "./land.ts";
import { type Book, failureOf, trackWork } from "./task-now.ts";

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
  /** The task that shows the merge while it runs, and its result. */
  book?: Book;
};
export type GateBook = Book;
type Merged = { status: number | null; stdout?: string; stderr?: string };

/** Runs one `gh pr merge` of PR number at head and shows it on its task: merging, then merged or refused. */
export function trackMerge<T extends Merged>(book: Book | undefined, number: number, head: string, merge: () => Promise<T>): Promise<T> {
  return trackWork(book, { step: "land", text: `merging #${number}`, head }, merge, result => result.status === 0
    ? { text: `merged #${number}` }
    : { text: `merge of #${number}`, failure: failureOf("merge refused", String(result.stderr ?? "").trim().split("\n")[0] || `exit ${result.status}`) });
}

/** Temmo's own harness CLI: the gated repo (jev-debugger and others) has no harness-core of its own. */
const HARNESS_BIN = fileURLToPath(new URL("../harness-core/bin/harness.mjs", import.meta.url));

/** Runs `harness gate <pr> --sha <head>`; a head the gate did not look at, and any error, refuse (fail closed). */
export async function harnessGate(run: LandRun, cwd: string, number: number, headSha: string): Promise<GateAnswer> {
  const result = await run(process.execPath, [HARNESS_BIN, "gate", String(number), "--sha", headSha, "--json"], { cwd, encoding: "utf8" })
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

/** The gate's wait reason when no review was posted at the head: the one wait harnessReview can clear. */
export const NO_REVIEW_STATUS = "no harness/review status at the head";
const LEVELS = ["low", "medium", "high"] as const;
export type RiskLevel = (typeof LEVELS)[number];
export type ReviewVerdict = { level?: RiskLevel; reason?: string; author: string; reviewer: string };

/**
 * Posts `harness review <pr>` (the harness/review status and comment) for an approval, at its level when it named one at
 * or above the floor `harness risk` prints, else at the floor. Throws LandRefused when either command fails;
 * the harness CLI refuses a lowered level and an author equal to the reviewer.
 */
export async function harnessReview(run: LandRun, cwd: string, number: number, { level, reason, author, reviewer }: ReviewVerdict): Promise<{ level: RiskLevel; reason: string }> {
  const harness = (argv: string[]) => run(process.execPath, [HARNESS_BIN, ...argv], { cwd, encoding: "utf8" })
    .catch((err: Error) => { throw new LandRefused(`#${number} harness ${argv[0]} did not run: ${err.message}`); });
  const risk = await harness(["risk", String(number), "--json"]);
  const floor = parseGateJson(risk.stdout)?.level;
  if (risk.status !== 0 || !LEVELS.includes(floor)) throw new LandRefused(`#${number} harness risk failed: ${firstLine(risk.stderr) || `exit ${risk.status ?? "by signal"}`}`);
  const raised = level !== undefined && LEVELS.indexOf(level) > LEVELS.indexOf(floor);
  const verdict = { level: raised ? level : floor as RiskLevel, reason: raised || level === floor ? reason || "at the floor" : "at the floor" };
  const posted = await harness(["review", String(number), "--level", verdict.level, "--reason", verdict.reason, "--author", author, "--reviewer", reviewer]);
  if (posted.status !== 0) throw new LandRefused(`#${number} harness review failed: ${firstLine(posted.stderr) || firstLine(posted.stdout) || `exit ${posted.status ?? "by signal"}`}`);
  return verdict;
}

function firstLine(text: unknown): string {
  return String(text ?? "").trim().split("\n")[0] ?? "";
}

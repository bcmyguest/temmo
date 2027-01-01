// The Merge question Decisions shows for a PR: how the merge sweep names it, and where the operator stands on it.
import type { MergeAsk } from "./factory-home.ts";
import { heldAnswer } from "./land.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- the task store holds untyped records
type Json = any;

/** How the merge sweep's question names a PR at one head; lib/merge-sweep.ts writes it and mergeAsk reads it. */
export const sweepAskName = (number: number, headSha: string): string => `Merge #${number} (${headSha.slice(0, 12)})?`;

/** The operator's answer on PR number at headSha, to the sweep or a high-risk hold; null when neither asked. */
export function mergeAsk(task: Json, number: number, headSha: string): MergeAsk | null {
  const question = task.question;
  if (question?.by !== "merge-sweep" || !String(question.text ?? "").startsWith(sweepAskName(number, headSha))) return heldAnswer(task, number, headSha);
  const answer = question.answer?.text;
  return answer === "Merge" ? "merge" : answer ? "hold" : "waiting";
}

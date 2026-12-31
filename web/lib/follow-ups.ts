// What the Compare screen says about the operator's follow-ups (docs/threads.md "Compare attempts").
import type { AttemptView, ComparisonView } from "./compare.ts";

/** Whom a follow-up went to, in the words of the screen; `all` are the attempts that could take one. */
export const sentTo = (names: string[], all: number): string => (names.length < all ? names.join(" and ") + " only" : all > 1 ? "all agents" : names.join(""));

/** The last follow-up when an attempt that got it has done nothing since: the server still shows its earlier result. Null when there is none. */
export function waitingFollowUp({ followUps, attempts, kept, stopped }: Pick<ComparisonView, "followUps" | "attempts" | "kept" | "stopped">): string | null {
  const last = followUps?.at(-1);
  const got = attempts.filter(attempt => last?.to.some(item => item.n === attempt.n));
  if (!last || !stopped || kept || !got.some(attempt => attempt.open && (attempt.at ?? 0) < last.at)) return null;
  return `Follow-up sent to ${sentTo(got.map(attempt => attempt.name), openOf(attempts).length)}. Compare returns when the agents stop.`;
}

/** The attempts whose session can take a message. */
export const openOf = (attempts: AttemptView[]): AttemptView[] => attempts.filter(attempt => attempt.open && attempt.session);

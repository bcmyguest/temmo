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

const QUOTE_MAX = 60;

function quoted(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line ? `“${line.length > QUOTE_MAX ? line.slice(0, QUOTE_MAX - 1).trimEnd() + "…" : line}”` : "with an image";
}

/** One line on which of the compared attempts got which follow-up; empty when all of them got every one. */
export function unevenLine(followUps: ComparisonView["followUps"], compared: Pick<AttemptView, "n" | "name">[]): string {
  const got = (followUps ?? []).map(({ text, to }) => ({ text, names: compared.filter(attempt => to.some(item => item.n === attempt.n)).map(attempt => attempt.name) }));
  const uneven = got.filter(({ names }) => names.length > 0 && names.length < compared.length);
  if (!uneven.length) return "";
  if (uneven.length > 2) return `Not every agent got the same follow-ups: ${compared.map(({ name }) => `${name} got ${got.filter(item => item.names.includes(name)).length}`).join(", ")}.`;
  const [first, second] = uneven.map(({ text, names }) => ({ who: names.join(" and "), what: quoted(text) }));
  return `Only ${first.who} got the follow-up ${first.what}${second ? `, only ${second.who} ${second.what}` : ""}.`;
}

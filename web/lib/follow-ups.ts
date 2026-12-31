// What the Compare screen says about the operator's follow-ups (docs/threads.md "Compare attempts").
import { commaList, listNames, type AttemptView, type ComparisonView } from "./compare.ts";

/** Whom a follow-up went to, in the words of the screen; `all` are the attempts that could take one. */
export const sentTo = (names: string[], all: number): string => (names.length < all ? listNames(names) + " only" : all > 1 ? "all agents" : names.join(""));

type Sent = Pick<ComparisonView, "followUps" | "attempts" | "kept" | "stopped">;

/** The attempts the last follow-up went to, and those of them that have done nothing since: the server still shows their earlier result. */
function lastSent({ followUps, attempts, kept, stopped }: Sent) {
  const last = followUps?.at(-1);
  const got = attempts.filter(attempt => last?.to.some(item => item.n === attempt.n));
  return { got, idle: last && stopped && !kept ? got.filter(attempt => attempt.open && (attempt.at ?? 0) < last.at) : [] };
}

/** True while an agent has yet to start on the last follow-up. */
export const followUpWaits = (sent: Sent): boolean => lastSent(sent).idle.length > 0;

/** What the screen says between a follow-up and the first agent that starts on it; null at any other time. */
export function waitingFollowUp(sent: Sent): string | null {
  const { attempts } = sent;
  const { got, idle } = lastSent(sent);
  if (!idle.length || idle.length < got.length) return null;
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
  if (uneven.length > 2) return `Not every agent got the same follow-ups: ${commaList(compared.map(({ name }) => `${name} got ${got.filter(item => item.names.includes(name)).length}`))}.`;
  const [first, second] = uneven.map(({ text, names }) => ({ who: listNames(names), what: quoted(text) }));
  return `Only ${first.who} got the follow-up ${first.what}${second ? `, only ${second.who} ${second.what}` : ""}.`;
}

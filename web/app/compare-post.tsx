"use client";
// Who a post in a comparison's thread reaches: every attempt, or the one picked here, and nobody else (docs/threads.md "Compare attempts").
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { Agent } from "@/lib/thread-groups";
import { commaList, shortOf, type ComparisonView } from "@/lib/compare";
import { openOf, sentTo } from "@/lib/follow-ups";
import { useComparison, type Comparing } from "./compare-attempts";

const NO_AGENTS: Agent[] = [];

type Only = { to: string; sessions: string[] };
/** `only` is the composer's destination, `one` the picked attempt's session, `held` true while nobody can take a post. */
export type ComparePost = {
  comparing: Comparing; only?: Only; one: string; held: boolean; picker: ReactNode;
  /** True while the composer stands on the Compare screen; `sending` says to whom a follow-up is on its way. */
  asking: boolean; sending: string; ask: () => void; track: <T>(sent: Promise<T>) => Promise<T>;
};

// The button and the composer replace each other, so focus moves with them.
const focusSoon = (id: string) => requestAnimationFrame(() => document.getElementById(id)?.focus());
export const ASK_ID = "compare-follow-up";

/** The words on the destination line and the sessions behind them. */
export function postTo({ attempts }: Pick<ComparisonView, "attempts">, picked: number): Only & { one: string } {
  const open = openOf(attempts);
  const one = open.find(attempt => attempt.n === picked);
  const to = one ? [one] : open;
  return {
    to: one ? "To " + one.name + " only" : !open.length ? "No agent can take a message now" : (open.length === 1 ? "To " : "To all agents: ") + commaList(open.map(shortOf)),
    sessions: to.map(attempt => attempt.session ?? ""), one: one?.session ?? "",
  };
}

/** The thread's comparison and its composer's recipient; an empty thread reads nothing. On the Compare screen (`onCompare`) the composer shows once asked for. */
export function useComparePost(project: string, thread: string, agents: Agent[] = NO_AGENTS, onCompare = false): ComparePost {
  const comparing = useComparison(project, project && thread, agents);
  const [picked, setPicked] = useState({ thread: "", n: 0 });
  const [asked, setAsked] = useState("");
  const [sending, setSending] = useState("");
  const { comparison, loading, reload } = comparing;
  const asking = onCompare && Boolean(thread) && asked === thread;
  const close = () => { setAsked(""); focusSoon(ASK_ID); };
  const ask = () => { setAsked(thread); focusSoon("composer"); };
  if (!comparison) return { comparing, one: "", held: loading, picker: null, asking, sending, ask, track: sent => sent };
  const n = picked.thread === thread ? picked.n : 0;
  const { one, ...only } = postTo(comparison, n);
  const open = openOf(comparison.attempts);
  const names = open.filter(attempt => !one || attempt.n === n).map(attempt => attempt.name);
  // Says at once that the post is on its way; a failure shows in the console's own notice, and the composer keeps the text.
  const track = async <T,>(sent: Promise<T>): Promise<T> => {
    if (asking) setSending(sentTo(names, open.length));
    try {
      const done = await sent;
      if (done === true) { reload(); if (asking) close(); }
      return done;
    } finally { setSending(""); }
  };
  const chips = open.length > 1 && <SendTo names={open.map(attempt => ({ n: attempt.n, name: attempt.name, short: shortOf(attempt) }))} picked={one ? n : 0} pick={next => setPicked({ thread, n: next })}/>;
  return {
    comparing, only, one, held: !only.sessions.length, asking, sending, ask, track,
    picker: asking ? <div className="mb-2 flex items-start justify-between gap-2">{chips || <span/>}<Button type="button" variant="ghost" size="sm" className="shrink-0 max-sm:min-h-11" onClick={close}>Close</Button></div> : chips ? <div className="mb-2">{chips}</div> : null,
  };
}

function SendTo({ names, picked, pick }: { names: { n: number; name: string; short: string }[]; picked: number; pick: (n: number) => void }) {
  return <fieldset className="flex min-w-0 flex-wrap items-center gap-1 text-sm">
    <legend className="sr-only">Send to</legend>
    {[{ n: 0, name: "All", short: "All" }, ...names].map(({ n, name, short }) => <label key={n} title={name === short ? undefined : name} className={cn("flex min-h-11 min-w-0 cursor-pointer items-center rounded-full border px-3 has-focus-visible:ring-2 has-focus-visible:ring-ring sm:min-h-8", n === picked ? "picked border-transparent" : "text-muted-foreground")}>
      <input type="radio" name="compare-send-to" className="sr-only" checked={n === picked} aria-label={name} onChange={() => pick(n)}/><span className="wrap-anywhere">{short}</span></label>)}
  </fieldset>;
}

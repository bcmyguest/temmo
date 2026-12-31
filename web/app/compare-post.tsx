"use client";
// Who a post in a comparison's thread reaches: every attempt, or the one picked here, and nobody else (docs/threads.md "Compare attempts").
import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { Agent } from "@/lib/thread-groups";
import type { ComparisonView } from "@/lib/compare";
import { useComparison, type Comparing } from "./compare-attempts";

const NO_AGENTS: Agent[] = [];

type Only = { to: string; sessions: string[] };
/** `only` is the composer's destination, `one` the picked attempt's session, `held` true while nobody can take a post. */
export type ComparePost = { comparing: Comparing; only?: Only; one: string; held: boolean; picker: ReactNode };

/** The words on the destination line and the sessions behind them. */
export function postTo({ attempts }: Pick<ComparisonView, "attempts">, picked: number): Only & { one: string } {
  const open = attempts.filter(attempt => attempt.open && attempt.session);
  const one = open.find(attempt => attempt.n === picked);
  const to = one ? [one] : open;
  return {
    to: one ? "To " + one.name + " only" : !open.length ? "No agent can take a message now" : (open.length === 1 ? "To " : "To all agents: ") + open.map(attempt => attempt.name).join(", "),
    sessions: to.map(attempt => attempt.session ?? ""), one: one?.session ?? "",
  };
}

/** The thread's comparison and its composer's recipient; an empty thread reads nothing. */
export function useComparePost(project: string, thread: string, agents: Agent[] = NO_AGENTS): ComparePost {
  const comparing = useComparison(project, project && thread, agents);
  const [picked, setPicked] = useState({ thread: "", n: 0 });
  const { comparison, loading } = comparing;
  if (!comparison) return { comparing, one: "", held: loading, picker: null };
  const n = picked.thread === thread ? picked.n : 0;
  const { one, ...only } = postTo(comparison, n);
  const open = comparison.attempts.filter(attempt => attempt.open);
  return {
    comparing, only, one, held: !only.sessions.length,
    picker: open.length > 1 ? <SendTo names={open.map(attempt => ({ n: attempt.n, name: attempt.name }))} picked={one ? n : 0} pick={next => setPicked({ thread, n: next })}/> : null,
  };
}

function SendTo({ names, picked, pick }: { names: { n: number; name: string }[]; picked: number; pick: (n: number) => void }) {
  return <fieldset className="mb-2 flex min-w-0 items-center gap-1 text-sm">
    <legend className="sr-only">Send to</legend>
    {[{ n: 0, name: "All" }, ...names].map(({ n, name }) => <label key={n} className={cn("flex min-h-11 min-w-0 cursor-pointer items-center rounded-full border px-3 has-focus-visible:ring-2 has-focus-visible:ring-ring sm:min-h-8", n === picked ? "border-primary bg-primary/10 font-medium" : "text-muted-foreground")}>
      <input type="radio" name="compare-send-to" className="sr-only" checked={n === picked} onChange={() => pick(n)}/><span className="truncate">{name}</span></label>)}
  </fieldset>;
}

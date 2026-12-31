"use client";
// The thread's attempts at one task: a working card per agent, from GET /api/compare (docs/threads.md "Compare attempts").
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Agent } from "@/lib/thread-groups";
import type { BoardTask, StepName } from "../../lib/factory-home";
import type { AttemptPhase, AttemptView, ComparisonView } from "@/lib/compare";
import { WorkingCard } from "./factory-page";
import { ask } from "./setting-switch";

const POLL_MS = 3_000;
const DOING: Record<AttemptPhase, string> = {
  waiting: "waiting for its turn to start", starting: "starting", queued: "waiting in the start queue", working: "working",
  "needs-you": "needs your answer", finished: "finished", failed: "failed", refused: "did not start",
};
const PLACE = { sandbox: "In a sandbox", host: "On this machine, no sandbox" };

export type Comparing = { comparison: ComparisonView | null; error: string; reload: () => void; set: (comparison: ComparisonView) => void };

/** A thread's comparison, read on opening and whenever its agents change, and every few seconds while an attempt can still change. */
export function useComparison(project: string, thread: string, agents: Agent[]): Comparing {
  const key = project + " " + thread;
  const [held, setHeld] = useState<{ key: string; comparison: ComparisonView | null; error: string }>({ key: "", comparison: null, error: "" });
  const latest = useRef(0);
  const reload = useCallback(() => {
    const mine = ++latest.current;
    if (!thread) return;
    void ask<{ comparison: ComparisonView | null }>("/api/compare?" + new URLSearchParams({ project, thread })).then(answer => {
      if (mine !== latest.current) return;
      // A failed read keeps what is on screen and says so.
      setHeld(last => answer.ok ? { key, comparison: answer.body.comparison, error: "" } : { key, comparison: last.key === key ? last.comparison : null, error: answer.error });
    });
  }, [project, thread, key]);
  const now = held.key === key ? held : { comparison: null, error: "" };
  const ids = now.comparison?.attempts.map(attempt => attempt.session) ?? [];
  const version = JSON.stringify(agents.filter(agent => ids.includes(agent.id)).map(agent => [agent.id, agent.runnerStatus, agent.turnStartAt, agent.openCallAt]));
  useEffect(() => { reload(); return () => { latest.current++; }; }, [reload, version]);
  const live = Boolean(now.comparison && !now.comparison.stopped);
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(reload, POLL_MS);
    return () => clearInterval(timer);
  }, [live, reload]);
  const set = useCallback((comparison: ComparisonView) => { latest.current++; setHeld({ key, comparison, error: "" }); }, [key]);
  return useMemo(() => ({ comparison: now.comparison, error: now.error, reload, set }), [now.comparison, now.error, reload, set]);
}

const stepOf = (phase: AttemptPhase): StepName => (phase === "finished" ? "check" : "build");

function cardOf(attempt: AttemptView, createdAt: number): BoardTask {
  const stopped = attempt.phase === "failed" || attempt.phase === "refused";
  const doing = DOING[attempt.phase] + (attempt.reason ? ": " + attempt.reason : "");
  return {
    id: String(attempt.n), title: attempt.name, status: "in-progress", owner: attempt.session ?? "", ownerRunningJobs: 0, review: null, updated: 0, last: null,
    activity: "", at: attempt.at ?? createdAt, step: stepOf(attempt.phase), doing, ...(stopped ? { failure: doing } : {}),
  };
}

/** What the cards say in one line, for the header and for a screen reader. */
export function attemptsLine({ attempts, stopped }: Pick<ComparisonView, "attempts" | "stopped">): string {
  const done = attempts.filter(attempt => attempt.phase === "finished").length;
  if (!stopped) return `${done} of ${attempts.length} agents finished`;
  const lost = attempts.filter(attempt => attempt.phase !== "finished").map(attempt => attempt.name);
  return lost.length ? `${done} finished; ${lost.join(" and ")} did not` : `${done} attempts finished`;
}

export function CompareAttempts({ comparing, now, open }: { comparing: Comparing; now: number; open: (session: string) => void }) {
  const { comparison, error, reload } = comparing;
  if (!comparison) return error ? <p role="alert" className="mx-auto mt-2 flex w-full max-w-3xl shrink-0 flex-wrap items-center gap-2 px-3 text-sm text-destructive">Could not load the attempts: {error}
    <Button type="button" size="sm" variant="outline" className="max-sm:min-h-11" onClick={reload}>Try again</Button></p> : null;
  return <section aria-label="Attempts" className="mx-auto flex max-h-[50dvh] w-full max-w-3xl shrink-0 flex-col gap-2 overflow-y-auto px-3 pt-2 pb-px">
    <p role="status" className="text-xs font-medium text-muted-foreground">{attemptsLine(comparison)}{error && " · could not refresh: " + error}</p>
    <ul className="grid gap-2 sm:grid-cols-2">
      {comparison.attempts.map(({ session, ...attempt }) => <li key={attempt.n} data-attempt={attempt.n} data-phase={attempt.phase} data-place={attempt.place ?? ""} className="min-w-0 wrap-anywhere">
        <WorkingCard item={cardOf(attempt, comparison.createdAt)} owner={attempt.place ? PLACE[attempt.place] : "No session"} now={now}/>
        {session && <Button type="button" variant="link" size="sm" className="px-1 max-sm:min-h-11" onClick={() => open(session)}>Open the chat with {attempt.name}</Button>}
      </li>)}
    </ul>
  </section>;
}

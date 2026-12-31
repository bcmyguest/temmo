"use client";
// The thread's attempts at one task: a working card per agent, from GET /api/compare (docs/threads.md "Compare attempts").
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Agent, Thread } from "@/lib/thread-groups";
import type { BoardTask, StepName } from "../../lib/factory-home";
import { listNames, type AttemptPhase, type AttemptView, type ComparisonView } from "@/lib/compare";
import { followUpWaits } from "@/lib/follow-ups";
import { cn } from "@/lib/utils";
import { KeptLine } from "./compare-keep";
import { standing } from "./create-pr";
import { WorkingCard } from "./factory-page";
import { ask } from "./setting-switch";

const POLL_MS = 3_000;
const DOING: Record<AttemptPhase, string> = {
  waiting: "waiting for its turn to start", starting: "starting", queued: "waiting in the start queue", working: "working",
  "needs-you": "needs your answer", saving: "saving its work", finished: "finished", failed: "failed", refused: "did not start",
};
const PLACE = { sandbox: "In a sandbox", host: "On this machine, no sandbox" };

export type Comparing = { comparison: ComparisonView | null; loading: boolean; error: string; reload: () => void; set: (comparison: ComparisonView) => void };

/** The attempts that were not kept and are about to close: still open, and no close of theirs failed. */
export const closingOf = ({ attempts, kept }: ComparisonView) => (kept ? attempts.filter(attempt => attempt.n !== kept.n && attempt.open && !kept.failed?.some(item => item.n === attempt.n)) : []);

/** A thread's comparison, read on opening and whenever its agents change, and every few seconds while an attempt can still change or has yet to start on a follow-up. */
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
  const live = Boolean(now.comparison && (!now.comparison.stopped || now.comparison.attempts.some(attempt => attempt.checking === true) || closingOf(now.comparison).length || followUpWaits(now.comparison)));
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(reload, POLL_MS);
    return () => clearInterval(timer);
  }, [live, reload]);
  const set = useCallback((comparison: ComparisonView) => { latest.current++; setHeld({ key, comparison, error: "" }); }, [key]);
  const loading = Boolean(thread) && held.key !== key;
  return useMemo(() => ({ comparison: now.comparison, loading, error: now.error, reload, set }), [now.comparison, loading, now.error, reload, set]);
}

// Only an agent at work, or one that failed at it, marks Build; no step is marked that nobody does.
const BUILDING = new Set<AttemptPhase>(["working", "needs-you", "saving", "failed"]);
const CHECKING = "running the project's checks";

/** True once the pull request of the thread's branch, which Keep made the kept attempt's, is merged. */
function landedOf(listed?: Thread): boolean {
  const pr = standing(listed?.prs);
  return pr?.state === "merged" && Boolean(pr.head) && pr.head === listed?.branch;
}

/** The steps an attempt is known to have behind it; one can be reviewed or merged without checks. */
function doneOf({ phase, checking, reviewed }: AttemptView, landed: boolean): StepName[] {
  if (phase !== "finished") return [];
  return ["build", ...(checking === "passed" ? ["check" as const] : []), ...(reviewed ? ["review" as const] : []), ...(landed ? ["land" as const] : [])];
}

function cardOf(attempt: AttemptView, { createdAt, kept }: ComparisonView, merged: boolean): BoardTask {
  const landed = merged && attempt.n === kept?.n;
  const stopped = attempt.phase === "failed" || attempt.phase === "refused";
  const checking = attempt.checking === true;
  const settled = kept && attempt.phase === "finished" ? (attempt.n === kept.n ? (landed ? "kept and merged" : "kept") : attempt.open ? "" : "closed, its work is saved") : "";
  const doing = settled || (checking ? CHECKING : DOING[attempt.phase]) + (attempt.reason ? ": " + attempt.reason : "");
  return {
    id: String(attempt.n), title: attempt.name, status: "in-progress", owner: attempt.session ?? "", ownerRunningJobs: 0, review: null, updated: 0, last: null,
    activity: "", at: attempt.at ?? createdAt, step: attempt.phase === "finished" ? "check" : "build", done: doneOf(attempt, landed), resting: !checking && !BUILDING.has(attempt.phase), doing, ...(stopped ? { failure: doing } : {}),
  };
}

/** What the cards say in one line, for the header and for a screen reader. */
export function attemptsLine({ attempts, stopped, kept }: Pick<ComparisonView, "attempts" | "stopped" | "kept">): string {
  if (kept && !stopped) return `${attempts.find(attempt => attempt.n === kept.n)?.name}, the one you kept, is working on`;
  const done = attempts.filter(attempt => attempt.phase === "finished").length;
  if (!stopped) return `${done} of ${attempts.length} agents finished`;
  const lost = attempts.filter(attempt => attempt.phase !== "finished").map(attempt => attempt.name);
  return lost.length ? `${done} finished; ${listNames(lost)} did not` : `${done} attempts finished`;
}

/** The task every attempt got, as the operator wrote it: one that does not fit three lines is cut until it is tapped. */
function TaskText({ text }: { text: string }) {
  const [whole, setWhole] = useState(false);
  const [cut, setCut] = useState(false);
  const words = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const node = words.current;
    if (!node || whole) return;
    const measure = () => setCut(node.scrollHeight > node.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [text, whole]);
  return <div data-task-text className="relative shrink-0 text-sm">
    <span ref={words} className={cn("whitespace-pre-wrap wrap-anywhere", whole ? "block" : "line-clamp-3")}>{text}</span>
    {cut && <button type="button" aria-expanded={whole} onClick={() => setWhole(!whole)} className={cn("flex min-h-11 cursor-pointer items-center rounded-md text-xs font-medium text-foreground underline underline-offset-4 hover:no-underline outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-8", !whole && "after:absolute after:inset-0")}>{whole ? "Show less" : "Show the whole task"}</button>}
  </div>;
}

export function CompareAttempts({ comparing, project, thread, listed, now, open, compare }: { comparing: Comparing; project: string; thread: string; listed?: Thread; now: number; open: (session: string) => void; compare: () => void }) {
  const { comparison, error, reload } = comparing;
  if (!comparison) return error ? <p role="alert" className="mx-auto mt-2 flex w-full max-w-3xl shrink-0 flex-wrap items-center gap-2 px-3 text-sm text-destructive">Could not load the attempts: {error}
    <Button type="button" size="sm" variant="outline" className="max-sm:min-h-11" onClick={reload}>Try again</Button></p> : null;
  return <section aria-label="Attempts" className="mx-auto flex max-h-[50dvh] min-h-0 w-full max-w-3xl flex-col gap-2 overflow-y-auto px-3 pt-2 pb-px">
    <TaskText text={comparison.prompt}/>
    <p role="status" className="text-xs font-medium text-muted-foreground">{attemptsLine(comparison)}{error && " · could not refresh: " + error}</p>
    <KeptLine comparing={comparing} project={project} thread={thread} listed={listed}/>
    {comparison.stopped && comparison.attempts.some(attempt => attempt.phase === "finished") && <Button type="button" className="shrink-0 max-sm:min-h-11 sm:self-start" onClick={compare}>Compare</Button>}
    <ul className="grid gap-2 sm:grid-cols-2">
      {comparison.attempts.map(({ session, ...attempt }) => <li key={attempt.n} data-attempt={attempt.n} data-phase={attempt.phase} data-place={attempt.place ?? ""} className="min-w-0 wrap-anywhere">
        <WorkingCard item={cardOf(attempt, comparison, landedOf(listed))} owner={attempt.place ? PLACE[attempt.place] : "No session"} now={now}>
          {session && <Button type="button" variant="outline" size="sm" className="mt-3 h-auto min-h-7 w-full py-1 whitespace-normal wrap-anywhere max-sm:min-h-11" onClick={() => open(session)}>Open the chat with {attempt.name}</Button>}
        </WorkingCard>
      </li>)}
    </ul>
  </section>;
}

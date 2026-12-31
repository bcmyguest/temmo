"use client";
// Two or three finished attempts side by side (docs/threads.md "Compare attempts"): the Compare and Code tabs of a comparison's thread.
import { useEffect, useState, type ReactNode } from "react";
import { ChevronLeft } from "lucide-react";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { Button } from "@/components/ui/button";
import type { AttemptView, AttemptWork, ComparisonView } from "@/lib/compare";
import { attemptsLine, type Comparing } from "./compare-attempts";
import { ChecksBar, useCheckRows, useChecks } from "./compare-checks";
import { CompareCode } from "./compare-code";
import { ReviewCard, reviewRows, useReview } from "./compare-review";
import { CompareTable, SizeCell } from "./compare-table";
import { ask } from "./setting-switch";

const TABS = [["compare", "Compare"], ["code", "Code"]] as const;
const TAB = "inline-flex min-h-9 flex-1 items-center justify-center rounded-md px-3 text-sm text-muted-foreground hover:text-foreground data-selected:bg-background data-selected:font-medium data-selected:text-foreground data-selected:shadow-xs max-md:min-h-11";
const PANEL = "flex flex-col gap-3 pt-3";

export type CompareTab = (typeof TABS)[number][0];
/** An attempt with what it changed; `work` is undefined while it is read. */
export type Compared = { attempt: AttemptView; work?: AttemptWork };
type ViewProps = { comparing: Comparing; project: string; thread: string; tab: string; setTab: (tab: CompareTab) => void; back: () => void };

/** The finished attempts' changes, read once per set of commits. */
function useWork(project: string, thread: string, comparison: ComparisonView | null) {
  const [held, setHeld] = useState<{ key: string; work: AttemptWork[]; error: string }>({ key: "", work: [], error: "" });
  const [tries, setTries] = useState(0);
  const key = comparison?.stopped ? JSON.stringify([project, thread, tries, comparison.attempts.map(attempt => [attempt.n, attempt.phase, attempt.at])]) : "";
  useEffect(() => {
    if (!key) return;
    let current = true;
    void ask<{ work: AttemptWork[] }>("/api/compare?" + new URLSearchParams({ project, thread, part: "work" })).then(answer => {
      if (current) setHeld(answer.ok ? { key, work: answer.body.work, error: "" } : { key, work: [], error: answer.error });
    });
    return () => { current = false; };
  }, [project, thread, key]);
  return { work: held.work, error: held.key === key ? held.error : "", retry: () => setTries(tries + 1) };
}

export function CompareView({ comparing, project, thread, tab, setTab, back }: ViewProps) {
  const { comparison, loading, error } = comparing;
  const { work, error: unread, retry } = useWork(project, thread, comparison);
  const checks = useChecks(project, thread, Boolean(comparison?.stopped && comparison.attempts.some(attempt => attempt.phase === "finished")), comparing.reload);
  const checkRows = useCheckRows(checks);
  const review = useReview(project, thread, Boolean(comparison?.stopped && comparison.attempts.filter(attempt => attempt.phase === "finished").length > 1));
  const finished = comparison?.attempts.filter(attempt => attempt.phase === "finished") ?? [];
  const compared: Compared[] = finished.map(attempt => ({ attempt, work: work.find(item => item.n === attempt.n) }));
  let body: ReactNode;
  if (!comparison) body = <Note>{loading ? "Loading the attempts…" : error ? "Could not load the attempts: " + error : "This thread holds no attempts to compare."}</Note>;
  else if (!comparison.stopped) body = <Note>{attemptsLine(comparison)}. Compare opens when all have stopped.</Note>;
  else if (!finished.length) body = <Note>No agent finished, so there is nothing to compare. Each card in the thread says why.</Note>;
  else body = <>
    {comparison.attempts.length > finished.length && <p role="status" className="pt-3 text-sm text-muted-foreground">{attemptsLine(comparison)}, so {finished.length > 1 ? "these are the ones compared" : "there is only one result"}.</p>}
    {unread && <p role="alert" className="flex flex-wrap items-center gap-2 pt-3 text-sm text-destructive">Could not read the changes: {unread} <Button type="button" size="sm" variant="outline" className="max-sm:min-h-11" onClick={retry}>Try again</Button></p>}
    <TabsPanel value="compare" className={PANEL}>
      {finished.length > 1 && <ReviewCard review={review} attempts={finished}/>}
      <CompareTable compared={compared} rows={[...reviewRows(review), ...checkRows, { label: "Size of the change", cell: item => <SizeCell {...item}/> }]}/>
      <ChecksBar checks={checks}/>
    </TabsPanel>
    <TabsPanel value="code" className={PANEL}><CompareCode compared={compared}/></TabsPanel>
  </>;
  return <Tabs value={tab} onValueChange={(next: unknown) => setTab(next as CompareTab)} className="flex min-h-0 flex-1 flex-col">
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-5xl px-3 py-3">
        <div className="flex items-center gap-2">
          <Button type="button" variant="ghost" size="sm" className="max-md:hidden" onClick={back}><ChevronLeft/>Back to the thread</Button>
          <TabsList aria-label="Comparison" className="flex min-w-0 flex-1 rounded-lg bg-muted p-1 md:max-w-xs">{TABS.map(([id, label]) => <TabsTab key={id} value={id} className={TAB}>{label}</TabsTab>)}</TabsList>
        </div>
        {body}
      </div>
    </div>
  </Tabs>;
}

function Note({ children }: { children: ReactNode }) {
  return <p role="status" className="py-12 text-center text-sm text-muted-foreground">{children}</p>;
}

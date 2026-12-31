"use client";
// Two or three finished attempts side by side (docs/threads.md "Compare attempts"): the Compare and Code tabs of a comparison's thread.
import { useEffect, useState, type ReactNode } from "react";
import { ChevronLeft } from "lucide-react";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { Button } from "@/components/ui/button";
import type { AttemptView, AttemptWork, ComparisonView } from "@/lib/compare";
import type { Thread } from "@/lib/thread-groups";
import { openOf, unevenLine, waitingFollowUp } from "@/lib/follow-ups";
import { attemptsLine } from "./compare-attempts";
import { ChecksBar, useCheckRows, useChecks } from "./compare-checks";
import { CompareCode } from "./compare-code";
import { KeepBar } from "./compare-keep";
import { ASK_ID, type ComparePost } from "./compare-post";
import { ReviewCard, reviewRows, suggestedOf, useReview } from "./compare-review";
import { CompareTable, SizeCell } from "./compare-table";
import { CompareTry, triedOf, type AttemptPreview } from "./compare-try";
import { ask } from "./setting-switch";

const TABS = [["compare", "Compare"], ["code", "Code"], ["try", "Try it"]] as const;
const TAB = "inline-flex min-h-9 flex-1 items-center justify-center rounded-md px-3 text-sm text-muted-foreground hover:text-foreground data-selected:picked max-md:min-h-11";
const PANEL = "flex flex-col gap-3 pt-3";

export type CompareTab = (typeof TABS)[number][0];
/** An attempt with what it changed; `work` is undefined while it is read. */
export type Compared = { attempt: AttemptView; work?: AttemptWork };
type ViewProps = { post: ComparePost; project: string; thread: string; listed?: Thread; tab: string; setTab: (tab: CompareTab) => void; back: () => void; open: (session: string) => void; previews?: AttemptPreview[] };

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

export function CompareView({ post, project, thread, listed, tab, setTab, back, open, previews }: ViewProps) {
  const { comparing } = post;
  const { comparison, loading, error } = comparing;
  const { work, error: unread, retry } = useWork(project, thread, comparison);
  const checks = useChecks(project, thread, Boolean(comparison?.stopped && comparison.attempts.some(attempt => attempt.phase === "finished")), comparing.reload);
  const checkRows = useCheckRows(checks);
  const review = useReview(project, thread, Boolean(comparison?.stopped && comparison.attempts.filter(attempt => attempt.phase === "finished").length > 1), JSON.stringify(comparison?.attempts.map(attempt => attempt.at)));
  // The cards mark Review once the answer is on record.
  const reviewed = review.view?.state === "done", { reload } = comparing;
  useEffect(() => { if (reviewed) reload(); }, [reviewed, reload]);
  const finished = comparison?.attempts.filter(attempt => attempt.phase === "finished") ?? [];
  const compared: Compared[] = finished.map(attempt => ({ attempt, work: work.find(item => item.n === attempt.n) }));
  const tried = triedOf(finished, previews);
  // A preview that closed takes its tab with it.
  const shown = tab === "try" && !tried.length ? "compare" : tab;
  const uneven = unevenLine(comparison?.followUps, finished);
  let body: ReactNode;
  if (!comparison) body = <Note>{loading ? "Loading the attempts…" : error ? "Could not load the attempts: " + error : "This thread holds no attempts to compare."}</Note>;
  else if (!comparison.stopped) body = <Note>{attemptsLine(comparison)}. {comparison.kept ? "The comparison is back when it stops." : `Compare ${comparison.followUps?.length ? "returns" : "opens"} when all have stopped.`}</Note>;
  else if (!finished.length) body = <Note>No agent finished, so there is nothing to compare. Each card in the thread says why.</Note>;
  else body = <>
    {comparison.attempts.length > finished.length && <p role="status" className="pt-3 text-sm text-muted-foreground">{attemptsLine(comparison)}, so {finished.length > 1 ? "these are the ones compared" : "there is only one result"}.</p>}
    {unread && <p role="alert" className="flex flex-wrap items-center gap-2 pt-3 text-sm text-destructive">Could not read the changes: {unread} <Button type="button" size="sm" variant="outline" className="max-sm:min-h-11" onClick={retry}>Try again</Button></p>}
    <TabsPanel value="compare" className={PANEL}>
      {finished.length > 1 && (review.view || !comparison.kept) && <ReviewCard review={review} attempts={finished} kept={Boolean(comparison.kept)}/>}
      {uneven && <p data-uneven className="text-sm text-muted-foreground wrap-anywhere">{uneven}</p>}
      <CompareTable compared={compared} rows={[...reviewRows(review), ...checkRows, { label: "Size of the change", cell: item => <SizeCell {...item}/> }]}/>
      <ChecksBar checks={checks}/>
    </TabsPanel>
    <TabsPanel value="code" className={PANEL}><CompareCode compared={compared}/></TabsPanel>
    {tried.length > 0 && <TabsPanel value="try" className={PANEL}><CompareTry tried={tried}/></TabsPanel>}
  </>;
  const told = post.sending ? `Sending the follow-up to ${post.sending}…` : comparison && waitingFollowUp(comparison);
  const canAsk = comparison && !comparison.kept && openOf(comparison.attempts).length > 0;
  const askButton = canAsk && <Button type="button" id={ASK_ID} variant="ghost" className="min-h-11 shrink-0" onClick={post.ask}>Send a follow-up</Button>;
  return <Tabs value={shown} onValueChange={(next: unknown) => setTab(next as CompareTab)} className="flex min-h-0 flex-1 flex-col">
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-5xl px-3 py-3">
        <div className="flex items-center gap-2">
          <Button type="button" variant="ghost" size="sm" className="max-md:hidden" onClick={back}><ChevronLeft/>Back to the thread</Button>
          <TabsList aria-label="Comparison" className="flex min-w-0 flex-1 rounded-lg bg-muted p-1 md:max-w-xs">{TABS.filter(([id]) => id !== "try" || tried.length > 0).map(([id, label]) => <TabsTab key={id} value={id} className={TAB}>{label}</TabsTab>)}</TabsList>
        </div>
        <p role="status" className="pt-3 text-sm font-medium empty:hidden">{told}</p>
        {body}
      </div>
    </div>
    {!post.asking && (askButton || (comparison?.stopped && finished.length > 0)) && <KeepBar comparing={comparing} project={project} thread={thread} listed={listed} suggested={suggestedOf(review)} open={open} more={askButton}/>}
  </Tabs>;
}

function Note({ children }: { children: ReactNode }) {
  return <p role="status" className="py-12 text-center text-sm text-muted-foreground">{children}</p>;
}

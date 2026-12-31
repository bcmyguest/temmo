"use client";
// The blind reviewer on the Compare tab: its suggestion above the table and the differences it found as rows. All of it is agent text, shown as plain text.
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import type { AttemptView, ReviewResult, ReviewView } from "@/lib/compare";
import { HarnessMark } from "./agent-mark";
import type { CompareRow } from "./compare-table";
import { ask } from "./setting-switch";

const POLL_MS = 3_000;

export type Review = { view: ReviewView | null; error: string; busy: boolean; again: () => Promise<void> };

/** The thread's review: opening asks the server for one, and so does each new `turn` of the agents; the server starts one only when there is something new to review. Then it reads until that is done. */
export function useReview(project: string, thread: string, enabled: boolean, turn: string): Review {
  const [view, setView] = useState<ReviewView | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const act = useCallback(async (again: boolean) => {
    setBusy(true);
    const answer = await ask<{ review: ReviewView | null }>("/api/compare", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op: "review", project, thread, again }) });
    if (answer.ok) setView(answer.body.review);
    setError(answer.ok ? "" : answer.error);
    setBusy(false);
  }, [project, thread]);
  // A review that ended on older work may have to be followed by one of the new work.
  const outdated = view?.state === "done" && view.older ? view.at : 0;
  useEffect(() => { if (enabled) void act(false); else setView(null); }, [enabled, act, turn, outdated]);
  const active = Boolean(view && view.state !== "done");
  useEffect(() => {
    if (!enabled || !active) return;
    const timer = setInterval(() => void ask<{ review: ReviewView | null }>("/api/compare?" + new URLSearchParams({ project, thread, part: "review" })).then(answer => {
      if (answer.ok) setView(answer.body.review);
      setError(answer.ok ? "" : answer.error);
    }), POLL_MS);
    return () => clearInterval(timer);
  }, [enabled, active, project, thread]);
  return { view, error, busy, again: () => act(true) };
}

/** The attempt the reviewer would keep; none once an attempt changed after the review. */
export const suggestedOf = ({ view }: Review): number | null => (view?.older ? null : view?.result?.pick ?? null);

/** One row per difference the reviewer found. */
export function reviewRows({ view }: Review): CompareRow[] {
  return (view?.result?.rows ?? []).map(row => ({ id: "difference " + row.label, label: row.label, cell: ({ attempt }) => row.cells.find(cell => cell.n === attempt.n)?.text ?? <span className="text-muted-foreground">Not reviewed</span> }));
}

function Verdict({ result, attempts }: { result: ReviewResult; attempts: AttemptView[] }) {
  const picked = attempts.find(attempt => attempt.n === result.pick);
  return <>
    {picked ? <>
      <p className="text-xs text-muted-foreground">Suggested by a reviewer who did not see the names</p>
      <h2 className="flex items-center gap-1.5 text-lg font-bold"><HarnessMark peer={picked.harness}/>{picked.name}</h2>
    </> : <>
      <p className="text-xs text-muted-foreground">From a reviewer who did not see the names</p>
      <h2 className="text-lg font-bold">No clear winner</h2>
    </>}
    <p className="text-sm wrap-anywhere">{result.why} {result.instead}</p>
  </>;
}

/** The card above the table: the suggestion, the wait for it, or why there is none. */
export function ReviewCard({ review: { view, error, busy, again }, attempts, kept }: { review: Review; attempts: AttemptView[]; kept: boolean }) {
  const done = view?.state === "done";
  // After the choice a new review would change nothing.
  const retry = !kept && ((done && (!view.result || view.older)) || (!view && error));
  return <section aria-label="Suggestion" aria-live="polite" data-review={view?.state ?? ""} className="flex flex-col gap-1.5">
    {done && view.result ? <Verdict result={view.result} attempts={attempts}/>
      : done || error ? <><h2 className="text-lg font-bold">No suggestion</h2>{done && <p className="text-sm text-muted-foreground wrap-anywhere">{view.reason}</p>}</>
      : <><h2 className="text-lg font-bold">A reviewer is comparing the results{view?.again && " again"}</h2><p className="text-sm text-muted-foreground">{view?.again && "The work changed after your follow-up. "}It runs in its own sandbox and does not see which agent wrote what. This takes a few minutes; the rest of the page is ready.</p></>}
    {done && view.older && <p className="text-sm text-muted-foreground">An agent changed its work after this review.</p>}
    {error && <p role="alert" className="text-sm text-destructive wrap-anywhere">The reviewer could not be reached: {error}</p>}
    {retry && <Button type="button" size="sm" variant="outline" className="self-start max-sm:min-h-11" disabled={busy} onClick={() => void again()}>{busy ? "Asking…" : "Ask the reviewer again"}</Button>}
  </section>;
}

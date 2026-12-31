"use client";
// The footer of a comparison: one button per finished attempt, one question, and what was kept once the server said so.
import { useState, type ReactNode } from "react";
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from "@ui-sdk/react/alert-dialog";
import { Button } from "@/components/ui/button";
import { listNames, shortOf, type AttemptView, type ComparisonView } from "@/lib/compare";
import { HarnessMark } from "./agent-mark";
import type { Thread } from "@/lib/thread-groups";
import { closingOf, type Comparing } from "./compare-attempts";
import { CreatePr } from "./create-pr";
import { ask } from "./setting-switch";

const BAR = "shrink-0 border-t bg-background px-3 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))]";
const DIALOG = "fixed inset-0 m-auto h-fit w-[min(28rem,calc(100vw-2rem))] rounded-xl bg-popover p-4 text-sm text-popover-foreground shadow-raised outline-none backdrop:bg-black/40";

type Props = { comparing: Comparing; project: string; thread: string; /** The thread as listed: its branch is the kept one's once it is chosen. */ listed?: Thread; suggested: number | null; open: (session: string) => void; /** What stands beside the choice. */ more?: ReactNode };

const theirs = (names: string[]) => (names.length > 1 ? "Their branches and saved work stay." : "Its branch and saved work stay.");

/** Sends the choice; `busy` holds the attempt that is being kept and `error` why it was not. */
function useKeep({ comparing, project, thread }: Pick<Props, "comparing" | "project" | "thread">) {
  const [busy, setBusy] = useState(0);
  const [error, setError] = useState("");
  const keep = async (n: number) => {
    setBusy(n);
    setError("");
    const answer = await ask<{ comparison: ComparisonView }>("/api/compare", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op: "keep", project, thread, n }) });
    if (answer.ok) comparing.set(answer.body.comparison); else setError(answer.error);
    setBusy(0);
    return answer.ok;
  };
  return { busy, error, keep, clear: () => setError("") };
}

/** What became of the choice, in the footer and in the thread; null while none was made. */
export function KeptLine({ comparing, project, thread, listed }: Omit<Props, "suggested" | "open" | "more">) {
  const { busy, error, keep } = useKeep({ comparing, project, thread });
  const { comparison } = comparing;
  const kept = comparison?.kept;
  if (!comparison || !kept) return null;
  const nameOf = (n: number) => comparison.attempts.find(attempt => attempt.n === n)?.name ?? "";
  const others = comparison.attempts.filter(attempt => attempt.n !== kept.n && attempt.session);
  const failed = (kept.failed ?? []).filter(item => others.some(attempt => attempt.n === item.n && attempt.open));
  const closing = closingOf(comparison);
  const closed = others.filter(attempt => !attempt.open);
  const loose = comparison.uncommitted ?? 0;
  return <div data-kept={kept.n} className="flex flex-col gap-1 text-sm">
    <p role="status"><span className="font-medium">You kept {nameOf(kept.n)}.</span> {closed.length > 0 && <>{listNames(closed.map(attempt => attempt.name))} {closed.length > 1 ? "are" : "is"} closed. {theirs(closed.map(attempt => attempt.name))}</>} {closing.length > 0 && <>Closing {listNames(closing.map(attempt => attempt.name))}…</>}</p>
    {failed.map(item => <p key={item.n} role="alert" className="text-destructive wrap-anywhere">{nameOf(item.n)} is still open: {item.reason}</p>)}
    {error && <p role="alert" className="text-destructive wrap-anywhere">Not closed: {error}</p>}
    {failed.length > 0 && <Button type="button" size="sm" variant="outline" className="h-auto min-h-7 self-start whitespace-normal wrap-anywhere max-sm:min-h-11" disabled={Boolean(busy)} onClick={() => void keep(kept.n)}>{busy ? "Closing…" : "Close " + listNames(failed.map(item => nameOf(item.n)))}</Button>}
    {comparison.stopped && loose > 0 && <p data-uncommitted className="wrap-anywhere">{loose === 1 ? "1 changed file is" : loose + " changed files are"} not committed, so a pull request would leave {loose === 1 ? "it" : "them"} out. Ask {nameOf(kept.n)} to commit first.</p>}
    {comparison.stopped && listed && <CreatePr project={project} thread={listed}/>}
  </div>;
}

function Question({ picked, others, busy, error, keep, close }: { picked: AttemptView; others: AttemptView[]; busy: boolean; error: string; keep: () => void; close: () => void }) {
  const names = others.map(attempt => attempt.name);
  const unsaved = others.filter(attempt => attempt.unsaved).map(attempt => attempt.name);
  return <AlertDialog open onOpenChange={open => { if (!open && !busy) close(); }}>
    <AlertDialogContent className={DIALOG}>
      <AlertDialogTitle className="text-lg font-bold">Keep {picked.name}?</AlertDialogTitle>
      <AlertDialogDescription className="mt-1 text-muted-foreground">{names.length ? `This closes ${listNames(names)}. ${theirs(names)}` : "No other agent is open."} You can choose only once.</AlertDialogDescription>
      {unsaved.length > 0 && <p className="mt-2 text-destructive">The last edits of {listNames(unsaved)} were not saved and may be lost.</p>}
      {error && <p role="alert" className="mt-2 text-destructive wrap-anywhere">Not kept: {error}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <Button type="button" variant="ghost" className="max-md:min-h-11" disabled={busy} onClick={close}>Cancel</Button>
        <Button type="button" className="h-auto min-h-8 min-w-0 shrink py-1.5 whitespace-normal wrap-anywhere max-md:min-h-11" disabled={busy} onClick={keep}>{busy ? "Keeping…" : "Yes, keep " + shortOf(picked)}</Button>
      </div>
    </AlertDialogContent>
  </AlertDialog>;
}

export function KeepBar({ comparing, project, thread, listed, suggested, open, more }: Props) {
  const { busy, error, keep, clear } = useKeep({ comparing, project, thread });
  const [asked, setAsked] = useState(0);
  const { comparison } = comparing;
  if (!comparison) return null;
  const { kept, attempts } = comparison;
  if (kept) {
    const own = attempts.find(attempt => attempt.n === kept.n);
    return <footer className={BAR}><div className="mx-auto flex w-full max-w-5xl flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
      <KeptLine comparing={comparing} project={project} thread={thread} listed={listed}/>
      {own?.session && <Button type="button" className="h-auto min-h-8 shrink py-1.5 whitespace-normal wrap-anywhere max-sm:min-h-11" onClick={() => open(own.session ?? "")}>Open the chat with {own.name}</Button>}
    </div></footer>;
  }
  // While an agent works there is nothing to choose yet.
  const finished = comparison.stopped ? attempts.filter(attempt => attempt.phase === "finished") : [];
  const picked = finished.find(attempt => attempt.n === asked);
  return <footer className={BAR}>
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-2 sm:flex-row">
      {finished.length > 0 && <div className="flex min-w-0 flex-1 gap-2">{finished.map(attempt => <Button key={attempt.n} type="button" variant={attempt.n === suggested ? "default" : "outline"} data-keep={attempt.n} aria-label={"Keep " + attempt.name} className="h-auto min-h-11 min-w-0 flex-1 px-2 py-1.5 whitespace-normal" onClick={() => { clear(); setAsked(attempt.n); }}>
        <HarnessMark peer={attempt.harness} className={finished.length > 2 ? "max-sm:hidden" : attempt.n === suggested ? "text-current" : undefined}/><span className="min-w-0 text-balance wrap-anywhere">Keep {shortOf(attempt)}</span></Button>)}</div>}
      {more}
    </div>
    {picked && <Question picked={picked} others={attempts.filter(attempt => attempt !== picked && attempt.open)} busy={busy === picked.n} error={error} close={() => setAsked(0)} keep={() => void keep(picked.n).then(ok => { if (ok) setAsked(0); })}/>}
  </footer>;
}

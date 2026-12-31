"use client";
import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { Check, ChevronDown, ChevronRight, Folder, GitBranch, Plus, Search } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { ago } from "@/lib/age";
import { STATE_TEXT } from "@/lib/session-state";
import type { Agent, OperatorTask, Thread } from "@/lib/thread-groups";
import { threadChoices, type ThreadChoice } from "@/lib/thread-choice";
import { cn } from "@/lib/utils";
import { useCoarsePointer } from "./coarse-pointer";

type Props = { project: string; threads: Thread[]; agents: Agent[]; tasks?: OperatorTask[]; now: number; thread: string; set: (id: string) => void };

const ROW = "flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-selected:picked";
const HEADING = "px-3 pb-1 pt-3 text-sm font-semibold text-foreground";
const STATE_CLASS = new Map(Object.entries({ "Waiting on you": STATE_TEXT.waiting, Working: STATE_TEXT.working, Failed: STATE_TEXT.failed }));

/** The branch each of the project's worktrees is on, by folder; empty until read, and when it cannot be. */
function useBranches(project: string, open: boolean): ReadonlyMap<string, string> {
  const [branches, setBranches] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    fetch(`/api/refs?project=${encodeURIComponent(project)}&kind=worktrees&q=`, { signal: controller.signal })
      .then(response => (response.ok ? response.json() as Promise<{ worktrees: { path: string; branch: string | null }[] }> : { worktrees: [] }))
      .then(body => setBranches(new Map(body.worktrees.flatMap(row => (row.branch ? [[row.path, row.branch] as const] : [])))))
      .catch(() => {});
    return () => controller.abort();
  }, [project, open]);
  return branches;
}

/** Up and Down walk the search field and the rows, in the order they show. */
function walk(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const stops = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-stop]")];
  const next = stops[stops.indexOf(document.activeElement as HTMLElement) + (event.key === "ArrowDown" ? 1 : -1)];
  event.preventDefault();
  next?.focus();
}

function Row({ row, now, selected, pick }: { row: ThreadChoice; now: number; selected: boolean; pick: (id: string) => void }) {
  const Where = row.isBranch ? GitBranch : Folder;
  return <button type="button" role="option" aria-selected={selected} data-stop data-thread-choice={row.id} onClick={() => pick(row.id)} className={ROW}>
    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span className="flex min-w-0 items-center gap-2">
        <span className={cn("min-w-0 truncate text-sm font-medium", row.unread && "font-semibold")}>{row.title}</span>
        {row.unread && <span className="shrink-0 rounded-md border px-1 text-xs text-foreground">Unread</span>}
      </span>
      <span className="text-xs text-muted-foreground"><span className={STATE_CLASS.get(row.state)}>{row.state}</span> · {ago(row.at, now)} · {row.agents}</span>
      {row.where && <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
        <Where aria-hidden className="size-3 shrink-0"/><span className="sr-only">{row.isBranch ? "Branch" : "Folder"} </span><span className="truncate">{row.where}</span></span>}
    </span>
    {selected && <Check aria-hidden className="size-4 shrink-0 text-foreground"/>}
  </button>;
}

/** Where the start goes: a new thread, or one of the project's threads (the agent joins its worktree). A sheet on a phone, a dialog on a wide screen. */
export function ThreadPicker({ project, threads, agents, tasks, now, thread, set }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [unfolded, setUnfolded] = useState(false);
  const coarse = useCoarsePointer();
  const branches = useBranches(project, open);
  const groups = useMemo(() => open ? threadChoices({ threads, agents, tasks, now, branches, query }) : [], [open, threads, agents, tasks, now, branches, query]);
  const current = threads.find(item => item.id === thread);
  const label = current ? current.title || "Untitled" : "New thread";
  const show = (next: boolean) => { setOpen(next); setQuery(""); setUnfolded(false); };
  const pick = (id: string) => { set(id); show(false); };
  const searching = Boolean(query.trim());
  return <Sheet open={open} onOpenChange={show}>
    <SheetTrigger asChild>
      <button type="button" aria-label={"Thread: " + label} title={"Thread: " + label}
        className="flex h-11 min-w-0 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground aria-expanded:bg-muted sm:h-7">
        <span className="min-w-0 max-w-48 truncate font-medium text-foreground sm:max-w-72">{label}</span>
        <ChevronDown aria-hidden className="size-3 shrink-0 opacity-60"/>
      </button>
    </SheetTrigger>
    <SheetContent side="none" onKeyDown={walk} showCloseButton={false}
      // A phone's keyboard would cover the list, so there the first row takes the focus.
      onOpenAutoFocus={(event: Event) => { event.preventDefault(); (event.currentTarget as HTMLElement).querySelector<HTMLElement>(coarse ? "[role=option]" : "input")?.focus(); }}
      className="inset-x-0 bottom-0 h-[92dvh] gap-0 rounded-t-2xl md:inset-x-auto md:bottom-auto md:left-1/2 md:top-[8dvh] md:h-auto md:max-h-[84dvh] md:w-[36rem] md:-translate-x-1/2 md:rounded-2xl">
      <div className="flex shrink-0 items-center justify-between gap-2 px-4 pt-2">
        <SheetTitle>Start in</SheetTitle>
        <button type="button" onClick={() => show(false)} className="h-11 rounded-md px-2 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">Cancel</button>
      </div>
      <SheetDescription className="sr-only">Pick a new thread, or an open thread in {project} for the agent to join.</SheetDescription>
      <div role="listbox" aria-label="New" className="shrink-0 px-2">
        <button type="button" role="option" aria-selected={!thread} data-stop onClick={() => pick("")} className={ROW}>
          <Plus aria-hidden className="size-4 shrink-0"/><span className="flex-1 text-sm font-medium">New thread</span>
          {!thread && <Check aria-hidden className="size-4 shrink-0"/>}
        </button>
      </div>
      <label className="mx-3 mt-2 flex h-11 shrink-0 items-center gap-2 rounded-lg border px-3 focus-within:ring-2 focus-within:ring-ring">
        <Search aria-hidden className="size-4 shrink-0 text-muted-foreground"/>
        <input data-stop type="search" aria-label="Search threads" placeholder="Search title or branch" value={query} onChange={event => setQuery(event.target.value)}
          className="h-full min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground md:text-sm"/>
      </label>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-[max(1rem,env(safe-area-inset-bottom))]">
        {groups.length === 0 && <p role="status" className="px-3 py-6 text-center text-sm text-muted-foreground">{searching ? "No thread matches." : "No open threads yet."}</p>}
        {groups.map(group => {
          const folded = group.id === "finished" && !searching && !unfolded;
          return <section key={group.id} aria-label={group.label}>
            {group.id === "finished" && !searching
              ? <button type="button" data-stop aria-expanded={unfolded} onClick={() => setUnfolded(!unfolded)} className={cn(ROW, "mt-2 text-sm text-muted-foreground")}>
                <ChevronRight aria-hidden className={cn("size-4 shrink-0 transition-transform", unfolded && "rotate-90")}/>{group.label} · {group.rows.length}</button>
              : <h3 className={HEADING}>{group.label} · {group.rows.length}</h3>}
            {!folded && <div role="listbox" aria-label={group.label + " threads"}>
              {group.rows.map(row => <Row key={row.id} row={row} now={now} selected={row.id === thread} pick={pick}/>)}
            </div>}
          </section>;
        })}
      </div>
    </SheetContent>
  </Sheet>;
}

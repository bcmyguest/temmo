"use client";
// The helper threads of a thread (docs/threads.md "Helpers"): rows under it in the sidebar, chips in its chat, and the way back.
import { useState } from "react";
import { ChevronRight, CircleAlert, CornerLeftUp } from "lucide-react";
import { cn } from "@/lib/utils";
import { helpersIn, type HelperThread, type ParentThread } from "@/lib/helper-threads";
import type { Thread } from "@/lib/thread-groups";
import { HarnessMark } from "./agent-mark";
import { Dot, StateText, ago } from "./chat-shared";

export type OpenThread = (next: { project: string; level: "thread"; thread: string }) => void;

const LIVE_SHOWN = 5;
const ROW = "flex w-full min-w-0 items-center gap-1.5 rounded-lg px-2 py-1 text-left text-xs text-muted-foreground hover:bg-sidebar-accent max-md:min-h-11";
const CHIP = "flex min-h-9 max-md:min-h-11 max-w-56 items-center gap-1.5 rounded-full border border-dashed px-2.5 text-sm hover:bg-accent";

const spoken = (helper: HelperThread) => "Open helper " + helper.title + " in " + helper.project;
const go = (open: OpenThread, thread: { project: string; id: string }) => open({ project: thread.project, level: "thread", thread: thread.id });

function HelperRow({ helper, project, current, now, open }: { helper: HelperThread; project: string; current: boolean; now: number; open: OpenThread }) {
  return <li>
    <button type="button" data-helper={helper.id} aria-label={spoken(helper) + (helper.state ? ", " + helper.state : "")} aria-current={current ? "true" : undefined} onClick={() => go(open, helper)} className={cn(ROW, current && "bg-sidebar-accent text-foreground")}>
      {helper.harnesses.slice(0, 1).map(peer => <HarnessMark key={peer} peer={peer} className="size-3.5 shrink-0"/>)}
      <span className="min-w-0 flex-1 truncate" title={helper.title}>{helper.title}</span>
      {helper.project !== project && <span className="max-w-24 shrink-0 truncate" title={helper.project}>{helper.project}</span>}
      {helper.state ? <StateText state={helper.state}/> : <span className="shrink-0 tabular-nums">{ago(helper.at, now)}</span>}
    </button>
  </li>;
}

/** A thread's helpers under its sessions: the first live ones, the rest behind one row. count is all of them, also past the list. */
export function HelperThreads({ helpers, count, project, selected, now, open }: { helpers: HelperThread[]; count: number; project: string; selected?: string; now: number; open: OpenThread }) {
  const [all, setAll] = useState(false);
  const live = helpers.filter(helper => helper.state || !helper.done).slice(0, LIVE_SHOWN);
  const rest = helpers.filter(helper => !live.includes(helper));
  const more = count - live.length, older = count - helpers.length;
  const row = (helper: HelperThread) => <HelperRow key={helper.id} helper={helper} project={project} current={helper.id === selected} now={now} open={open}/>;
  return <ul aria-label="Helpers" className="ml-3 flex flex-col gap-px pl-1">
    {live.map(row)}
    {more > 0 && <li>
      <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className={ROW}>
        <ChevronRight aria-hidden className={cn("size-3 shrink-0 transition-transform motion-reduce:transition-none", all && "rotate-90")}/>
        {more} {rest.every(helper => helper.done) ? "finished" : "more"} {more === 1 ? "helper" : "helpers"}
      </button>
      {all && <ul className="flex flex-col gap-px">{rest.map(row)}{older > 0 && <li className="px-2 py-1 text-xs text-muted-foreground">{older} older not listed</li>}</ul>}
    </li>}
  </ul>;
}

/** What a thread's row says of its helpers: the ones at work, and the failures the operator has not opened. */
export function HelperStates({ thread }: { thread: Pick<Thread, "helpers" | "helpersFailed"> }) {
  const working = helpersIn(thread, "working"), failed = thread.helpersFailed || 0;
  return <>
    {failed > 0 && <span data-helpers-failed={failed} className="flex items-center gap-1.5 text-xs font-medium text-destructive"><CircleAlert aria-hidden className="size-3 shrink-0"/>{failed} {failed === 1 ? "helper" : "helpers"} failed</span>}
    {working > 0 && <span className="flex items-center gap-1.5 text-xs text-foreground"><Dot state="working" silent/>{working} {working === 1 ? "helper" : "helpers"} working</span>}
  </>;
}

/** The line under a helper's title that names the thread it works for, with the project when it is another one. */
export function HelperOf({ parent, project }: { parent?: ParentThread; project: string }) {
  if (!parent?.title) return null;
  const text = "Helps " + parent.title + (parent.project !== project ? " in " + parent.project : "");
  return <span data-helps={parent.id} className="min-w-0 truncate text-xs text-muted-foreground" title={text}>{text}</span>;
}

export function ParentChip({ parent, open }: { parent?: ParentThread; open: OpenThread }) {
  if (!parent?.title || !parent.project) return null;
  const thread = { project: parent.project, id: parent.id };
  return <li className="shrink-0">
    <button type="button" data-parent-thread={parent.id} onClick={() => go(open, thread)} title={parent.title + " in " + parent.project} className={CHIP}>
      <CornerLeftUp aria-hidden className="size-3.5 shrink-0"/><span className="sr-only">Back to </span><span className="min-w-0 truncate">{parent.title}</span>
    </button>
  </li>;
}

export function HelperChips({ helpers = [], open }: { helpers?: HelperThread[]; open: OpenThread }) {
  return helpers.map(helper => <li key={helper.id} className="shrink-0">
    <button type="button" data-helper-chip={helper.id} onClick={() => go(open, helper)} aria-label={spoken(helper) + (helper.state ? ", " + helper.state : "")} title={helper.title + " in " + helper.project} className={cn(CHIP, helper.done && "text-muted-foreground")}>
      <Dot state={helper.state || (helper.done ? "offline" : "idle")} silent/><span className="min-w-0 truncate">{helper.title}</span>
    </button>
  </li>);
}

"use client";
// The lines under a thread's title in the sidebar: its helpers, the thread it helps, an AFK hold, and why it closed.
import type { ThreadRow } from "@/lib/thread-groups";
import { Dot, StateText } from "./chat-shared";
import { HelperOf, HelperStates } from "./helper-threads";

const CLOSED = new Map([["merged", "Merged"], ["quiet", "Quiet for a week"]]);

export function ThreadStates({ row, project, held }: { row: ThreadRow; project: string; held: boolean }) {
  const closed = row.shown === "archived" ? CLOSED.get(row.closedReason || "") : undefined;
  return <>
    <HelperStates thread={row}/>
    <HelperOf parent={row.parent} project={project}/>
    {held && <span data-held className="flex items-center gap-1.5"><Dot state="afk" silent/><StateText state="afk"/></span>}
    {closed && <span data-closed-reason={row.closedReason} className="text-xs text-muted-foreground">{closed}</span>}
  </>;
}

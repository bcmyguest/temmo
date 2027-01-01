"use client";
// The session panel's Activity tab, and the rows its Raw tab lists.
import { ChevronRight, CircleDot, CornerLeftUp, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { runState, subagentLabel } from "@/lib/activity-rows";
import { sessionState, STATE_LABELS } from "@/lib/session-state";
import { SUBAGENT_LABELS, subagentState } from "@/lib/subagent-state";
import { cn } from "@/lib/utils";
import { ActivityRow } from "./activity";
import { short } from "./chat-shared";

export { ActivityRow };

const SUBAGENT_DOT = { running: "bg-live", finished: "bg-muted-foreground/40", stale: "bg-muted-foreground" };

/** A session's subagent runs; picking one shows only that run's rows. */
export function SubagentList({ rows, session, run, pick, when, now, back, childRuns = [], agents = [], openChild }) {
  const runs = rows.filter(row => row.type === "subagent" && row.agent === session);
  const chosen = run && runs.find(row => row.run === run);
  if (chosen) return <div className="flex min-w-0 flex-col gap-3" data-run={chosen.run}>
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" size="sm" className="h-8 rounded-md" onClick={back}><CornerLeftUp/>Back to parent</Button>
      <button type="button" className="text-xs text-muted-foreground underline-offset-2 hover:underline" onClick={() => pick("")}>All subagents</button>
    </div>
    <p className="text-sm font-medium">{subagentLabel(chosen, now)}{chosen.description && " · " + chosen.description}</p>
    {chosen.rows.map(item => <ActivityRow key={item.id} row={item} when={when}/>)}
  </div>;
  if (!runs.length && !childRuns.length) return <div className="flex flex-col items-center gap-2 py-16 text-center">
    <p className="text-sm text-muted-foreground">{run ? "That subagent run is not in the recent activity." : "This session has not started any subagents."}</p>
    {!run && <p className="max-w-64 text-xs text-muted-foreground">Its own steps are in the chat. This tab lists the runs it delegated to.</p>}
  </div>;
  const childState = child => {
    const agent = agents.find(item => item.id === child.id);
    return STATE_LABELS[agent ? sessionState(agent, now) : "offline"];
  };
  const children = <ul aria-label="Child sessions" className="flex min-w-0 flex-col gap-2">
    {childRuns.map(child => <li key={child.id}>
      <button type="button" onClick={() => openChild(child)} className="flex w-full min-w-0 items-start gap-2.5 border-b py-2.5 text-left text-sm hover:bg-accent">
        <CircleDot aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground"/>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="min-w-0 font-medium">{child.kind} · {short(child.id)} · {childState(child)}</span>
          {child.description && <span className="min-w-0 truncate text-xs text-muted-foreground">{child.description}</span>}
        </span>
        <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground"/>
      </button>
    </li>)}
  </ul>;
  if (!runs.length) return children;
  return <div className="flex min-w-0 flex-col gap-4">
  {childRuns.length > 0 && children}
  <ul aria-label="Subagents" className="flex min-w-0 flex-col gap-2">
    {[...runs].reverse().map(row => <li key={row.id}>
      <button type="button" onClick={() => pick(row.run)} className="flex w-full min-w-0 items-start gap-2.5 border-b py-2.5 text-left text-sm hover:bg-accent">
        {runState(row, now) === "running" ? <LoaderCircle className="mt-0.5 size-4 shrink-0 animate-spin text-live"/> : <CircleDot aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground"/>}
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            <span aria-hidden className={cn("inline-block size-2 shrink-0 rounded-full", SUBAGENT_DOT[subagentState(row, now)])}/>
            <span className="shrink-0">{SUBAGENT_LABELS[subagentState(row, now)]}</span>
          </span>
          <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{subagentLabel(row, now)}</span>
          <span className="min-w-0 truncate text-xs text-muted-foreground">{row.description ? row.description + " · " : ""}started {when(row.time * 1000)}</span>
          {row.last && <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">{row.last.tool} {row.last.summary}</span>}
        </span>
        <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground"/>
      </button>
    </li>)}
  </ul>
  </div>;
}

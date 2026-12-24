"use client";
// The sidebar's Automation section: one collapsed row per team, pattern or factory run. The row shows the run's name and
// state and a Waiting on you mark when any member waits; expanding it lists the run's member sessions.
import { ChevronRight } from "lucide-react";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import { cn } from "@/lib/utils";
import type { Agent, RunRow, Thread } from "@/lib/thread-groups";
import { SessionTree, missingSession, type OpenSession } from "./thread-sessions";

type Selected = Parameters<typeof SessionTree>[0]["selected"];

function RunItem({ run, all, homes, selected, now, open, stop }: {
  run: RunRow; all: Agent[]; homes?: Map<string, Thread>; selected: Selected; now: number; open: OpenSession; stop?: (session: string) => void;
}) {
  const byId = new Map(all.map(agent => [agent.id, agent]));
  const members = [...new Set(run.threads.flatMap(row => row.sessions || []))].map(id => byId.get(id) || missingSession(id));
  const current = selected.level === "session" && members.some(agent => agent.id === selected.session);
  return <li className="min-w-0">
    <Collapsible data-run={run.id} data-run-waiting={run.waiting || undefined} className="group/run min-w-0">
      <CollapsibleTrigger title={run.name + " · run " + run.id}
        className={cn("flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-sidebar-accent max-md:py-2.5", current && "bg-sidebar-accent/60")}>
        <ChevronRight aria-hidden className="size-3 shrink-0 text-muted-foreground transition-transform group-data-[open]/run:rotate-90 motion-reduce:transition-none"/>
        {run.waiting && <span role="img" aria-label="Waiting on you" className="size-1.5 shrink-0 rounded-full bg-primary"/>}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className={cn("truncate", (current || run.waiting) && "font-medium")}>{run.name}</span>
          {run.pattern && run.pattern !== run.name && <span className="truncate text-xs text-muted-foreground">{run.pattern}</span>}
        </span>
        <span className={cn("shrink-0 text-xs", run.state === "failed" ? "text-destructive" : "text-muted-foreground")}>{run.state}</span>
      </CollapsibleTrigger>
      <CollapsiblePanel>
        {members.length > 0 ? <SessionTree sessions={members} all={all} homes={homes} label={"Members of " + run.name} selected={selected} now={now} open={open} stop={stop}/>
          : <p className="ml-4 px-2 py-1 text-xs text-muted-foreground">No member sessions yet.</p>}
      </CollapsiblePanel>
    </Collapsible>
  </li>;
}

/** Every run under Automation, as the sidebar's second section; nothing when no run has a thread. */
export function AutomationRuns({ runs, all, homes, selected, now, open, stop }: {
  runs: RunRow[]; all: Agent[]; homes?: Map<string, Thread>; selected: Selected; now: number; open: OpenSession; stop?: (session: string) => void;
}) {
  if (!runs.length) return null;
  const waiting = runs.filter(run => run.waiting).length;
  return <section aria-labelledby="sidebar-automation" data-section="automation" className="flex flex-col">
    <h2 id="sidebar-automation" className="flex items-center gap-1.5 px-2 pb-1 pt-2 text-xs font-medium text-foreground">
      <span className="flex-1">Automation</span>
      {waiting > 0 && <span className="text-primary tabular-nums" aria-label={waiting + " waiting on you"}>{waiting}</span>}
      <span className="font-normal text-muted-foreground tabular-nums">{runs.length}</span>
    </h2>
    <ul className="flex flex-col">
      {runs.map(run => <RunItem key={run.id} run={run} all={all} homes={homes} selected={selected} now={now} open={open} stop={stop}/>)}
    </ul>
  </section>;
}

"use client";
// One line inside a project: how many threads are live in every project, the list of them, and the next one that waits on the operator.
import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@ui-sdk/react/popover";
import { cn } from "@/lib/utils";
import { fleetKey, liveThreads, nextWaiting, type FleetThread, type Visit } from "@/lib/fleet-threads";
import { FleetRow } from "./fleet-threads";
import type { SidebarProps } from "./thread-sidebar";

const BUTTON = "flex min-h-11 min-w-0 items-center gap-1.5 rounded-md px-2.5 text-left text-sm hover:bg-sidebar-accent focus-visible:-outline-offset-2 md:min-h-9 md:px-2";
// Kept while the page lives, so Next goes on where it was after the line unmounts for the keyboard.
const visits = new Map<string, Visit>();
let visited = 0;

/** The open thread, also when the address names only one of its sessions. */
function openThread({ data, selected }: SidebarProps): FleetThread | undefined {
  const { session } = selected;
  const id = selected.thread || (session && (data.threads || []).find(thread => (thread.sessions || []).includes(session))?.id);
  return id ? data.fleet?.threads.find(row => row.id === id && row.project === selected.project) : undefined;
}

export function LiveLine({ sidebar }: { sidebar: SidebarProps }) {
  const { data, now, navigate, phone } = sidebar;
  const [open, setOpen] = useState(false);
  const here = openThread(sidebar), key = here && fleetKey(here), activityAt = here?.activityAt || 0;
  useEffect(() => { if (key) visits.set(key, { order: ++visited, activityAt }); }, [key, activityAt]);
  const groups = liveThreads(data.fleet?.threads || []);
  if (!groups.some(group => group.rows.some(row => row !== here))) return null;
  const next = nextWaiting(groups.find(group => group.id === "waiting")?.rows || [], here, visits);
  const go = (row: FleetThread) => { setOpen(false); navigate({ project: row.project, level: "thread", thread: row.id }); };
  return <section aria-label="Live threads" data-live-line className="flex shrink-0 gap-1 px-1 shadow-[0_-1px_0_var(--sidebar-border)] md:flex-col md:gap-0 md:px-2 md:pb-2 md:shadow-none">
    <Popover open={open} onOpenChange={setOpen} presentation={phone ? "sheet" : "popover"}>
      <PopoverTrigger className={cn(BUTTON, "data-open:bg-sidebar-accent", next && "max-md:shrink-0")}>
        <span className="min-w-0 flex-1 truncate">{groups.map((group, index) => <span key={group.id} className={group.id === "waiting" ? "font-medium text-primary" : "text-muted-foreground"}>
          {index > 0 && <span className="text-muted-foreground"> · </span>}{group.rows.length} {group.id}</span>)}</span>
        <ChevronDown aria-hidden className="size-4 shrink-0 text-muted-foreground"/>
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={4} className={cn("z-50 flex flex-col gap-2 bg-popover text-popover-foreground shadow-raised outline-none",
        phone ? "max-h-[75dvh] w-full rounded-t-2xl px-3 pb-[max(1rem,env(safe-area-inset-bottom))] pt-4" : "max-h-[min(70vh,var(--available-height))] w-80 rounded-xl p-2")}>
        <PopoverTitle className="px-2 text-sm font-medium max-md:text-base">Live threads</PopoverTitle>
        <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">{groups.map(group => <section key={group.id} aria-label={group.label}>
          <h3 className={cn("px-2 py-1 text-xs font-medium", group.id === "waiting" ? "text-primary" : "text-muted-foreground")}>{group.label}</h3>
          <ul className="flex flex-col">{group.rows.map(row => <FleetRow key={fleetKey(row)} row={row} now={now} open={go} current={row === here}/>)}</ul>
        </section>)}</div>
      </PopoverContent>
    </Popover>
    {next && <button type="button" data-next-waiting={next.id} title={`${next.title}, ${next.project}`} onClick={() => go(next)} className={cn(BUTTON, "max-md:flex-1")}>
      <span className="flex min-w-0 flex-1 flex-col md:flex-row md:items-baseline md:gap-1.5">
        <span className="shrink-0 font-medium max-md:text-xs">Next waiting<span className="sr-only">: </span></span>
        <span className="truncate text-xs text-muted-foreground">{next.title}<span className="sr-only">, {next.project}</span></span>
      </span>
      <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground"/>
    </button>}
  </section>;
}

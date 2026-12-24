"use client";
// One line inside a project: how many threads are live in every project, the list of them, and the next one that waits on the operator.
import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@ui-sdk/react/popover";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { fleetKey, liveThreads, nextWaiting, type FleetThread } from "@/lib/fleet-threads";
import { FleetRow } from "./fleet-threads";
import type { SidebarProps } from "./thread-sidebar";

const BUTTON = "flex min-h-11 min-w-0 items-center gap-1.5 rounded-md px-2.5 text-left text-sm hover:bg-sidebar-accent focus-visible:-outline-offset-2 md:min-h-9 md:px-2";
// Kept while the page lives, so Next goes on where it was after the line unmounts for the keyboard.
const visits = new Map<string, number>();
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
  const opener = useRef<HTMLButtonElement>(null);
  const here = openThread(sidebar), key = here && fleetKey(here);
  useEffect(() => { if (key) visits.set(key, ++visited); }, [key]);
  const groups = liveThreads(data.fleet?.threads || []);
  if (!groups.some(group => group.rows.some(row => row !== here))) return null;
  const next = nextWaiting(groups.find(group => group.id === "waiting")?.rows || [], here, visits);
  const go = (row: FleetThread) => { setOpen(false); navigate({ project: row.project, level: "thread", thread: row.id }); };
  const label = <>
    <span className="min-w-0 flex-1 truncate">{groups.map((group, index) => <span key={group.id} className={group.id === "waiting" ? "font-medium text-primary" : "text-muted-foreground"}>
      {index > 0 && <span className="text-muted-foreground"> · </span>}{group.rows.length} {group.id}</span>)}</span>
    <ChevronDown aria-hidden className="size-4 shrink-0 text-muted-foreground"/>
  </>;
  const list = <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">{groups.map(group => <section key={group.id} aria-label={group.label}>
    <h3 className={cn("px-2 py-1 text-xs font-medium", group.id === "waiting" ? "text-primary" : "text-muted-foreground")}>{group.label}</h3>
    <ul className="flex flex-col">{group.rows.map(row => <FleetRow key={fleetKey(row)} row={row} now={now} open={go} current={row === here}/>)}</ul>
  </section>)}</div>;
  return <section aria-label="Live threads" data-live-line className="flex shrink-0 gap-1 px-1 shadow-[0_-1px_0_var(--sidebar-border)] md:flex-col md:gap-0 md:px-2 md:pb-2 md:shadow-none">
    {phone ? <>
      <button ref={opener} type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)} className={cn(BUTTON, next ? "shrink-0" : "flex-1")}>{label}</button>
      {/* Not the popover's own sheet: a tap while that one slides in closes it instead of opening the thread. */}
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="bottom" aria-describedby={undefined} onCloseAutoFocus={(event: Event) => { event.preventDefault(); opener.current?.focus(); }}
          className="flex max-h-[75dvh] flex-col gap-2 rounded-t-2xl px-3 pb-[max(1rem,env(safe-area-inset-bottom))] pt-4">
          <SheetTitle className="px-2 text-base font-medium">Live threads</SheetTitle>
          {list}
        </SheetContent>
      </Sheet>
    </> : <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger className={cn(BUTTON, "data-open:bg-sidebar-accent")}>{label}</PopoverTrigger>
      <PopoverContent align="start" sideOffset={4} className="z-50 flex max-h-[min(70vh,var(--available-height))] w-80 flex-col gap-2 rounded-xl bg-popover p-2 text-popover-foreground shadow-raised outline-none">
        <PopoverTitle className="px-2 text-sm font-medium">Live threads</PopoverTitle>
        {list}
      </PopoverContent>
    </Popover>}
    {next && <button type="button" data-next-waiting={next.id} title={`${next.title}, ${next.project}`} onClick={() => go(next)} className={cn(BUTTON, "max-md:flex-1")}>
      <span className="flex min-w-0 flex-1 flex-col md:flex-row md:items-baseline md:gap-1.5">
        <span className="truncate font-medium max-md:text-xs md:shrink-0">Next waiting<span className="font-normal text-muted-foreground md:sr-only"> · {next.project}</span></span>
        <span className="truncate text-xs text-muted-foreground"><span className="sr-only">: </span>{next.title}</span>
      </span>
      <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground"/>
    </button>}
  </section>;
}

"use client";
// Threads of every project: the list above the projects in the sidebar, Home's recent ones, and the unread count that filters them.
import { useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { FLEET_GROUPS, fleetGroups, type FleetThread, type FleetThreads } from "@/lib/fleet-threads";
import { elapsed } from "@/lib/thread-groups";
import { bellBadge } from "@/lib/thread-unread";
import { HarnessMark } from "./agent-mark";

type Open = (thread: FleetThread) => void;
export type UnreadFilter = { on: boolean; set: (on: boolean) => void };

const STATE = { waiting: "Waiting on you", working: "Working", afk: "AFK hold" };
const SHOWN = 8;
const RECENT_ON_HOME = 5;

/** How many threads are unread; pressed, the list holds only those. Hidden with none unread, unless it still filters. */
export function UnreadCount({ count, filter }: { count: number; filter: UnreadFilter }) {
  if (!count && !filter.on) return null;
  return <button type="button" data-tap data-unread-count={count} aria-pressed={filter.on} onClick={() => filter.set(!filter.on)}
    title={filter.on ? "Show every thread" : "Show only unread threads"}
    className={cn("shrink-0 rounded-md border px-2 py-0.5 text-xs font-medium tabular-nums text-foreground hover:bg-accent max-md:rounded-lg max-md:px-3 max-md:py-1", filter.on && "border-transparent bg-selected text-selected-foreground")}>
    {bellBadge(count)} unread
  </button>;
}

export function FleetRow({ row, now, open, current = false }: { row: FleetThread; now: number; open: Open; current?: boolean }) {
  return <li>
    <button type="button" data-fleet-thread={row.id} aria-current={current ? "page" : undefined} onClick={() => open(row)}
      className="flex min-h-11 w-full min-w-0 flex-col justify-center gap-0.5 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-accent aria-[current]:bg-selected aria-[current]:font-semibold aria-[current]:text-selected-foreground aria-[current]:[&_.text-muted-foreground]:text-selected-foreground">
      <span className="flex w-full min-w-0 items-center gap-2">
        {row.unread && <span role="img" aria-label="Unread" className="size-1.5 shrink-0 rounded-full bg-foreground"/>}
        <span className={cn("min-w-0 flex-1 truncate font-medium", row.unread && "font-bold")} title={row.title}>{row.title}</span>
        {row.at > 0 && <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{elapsed(now - row.at)}</span>}
      </span>
      <span className="flex w-full min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        {row.harnesses.map(peer => <HarnessMark key={peer} peer={peer} className="size-3.5"/>)}
        <span className="min-w-0 truncate">{row.project}</span>
        {row.state && <span className={cn("shrink-0", !current && row.state === "waiting" && "text-primary", !current && row.state === "working" && "text-live")}>· {STATE[row.state]}</span>}
        {row.helpersFailed && <span data-helpers-failed={row.helpersFailed} className="shrink-0 font-medium text-destructive">· {row.helpersFailed} {row.helpersFailed === 1 ? "helper" : "helpers"} failed</span>}
        {current && <span className="shrink-0 font-medium">· Open now</span>}
      </span>
    </button>
  </li>;
}

function FleetGroup({ id, label, rows, now, open }: { id: string; label: string; rows: FleetThread[]; now: number; open: Open }) {
  const [all, setAll] = useState(false);
  if (!rows.length) return null;
  const shown = all ? rows : rows.slice(0, SHOWN);
  return <section aria-label={label} data-fleet-group={id}>
    {/* A waiting thread can hold several questions, so its heading carries no number the Decisions badge would contradict. */}
    <h3 className={cn("px-2 py-1 text-xs font-medium", id === "waiting" ? "text-primary" : "text-muted-foreground")}>{label}{id !== "waiting" && id !== "recent" && " · " + rows.length}</h3>
    <ul className="flex flex-col">{shown.map(row => <FleetRow key={row.project + row.id} row={row} now={now} open={open}/>)}</ul>
    {rows.length > shown.length && <button type="button" onClick={() => setAll(true)}
      className="flex min-h-9 w-full items-center rounded-md px-2 text-left text-xs text-muted-foreground hover:bg-accent hover:text-foreground max-md:min-h-11">Show {rows.length - shown.length} more</button>}
  </section>;
}

/** The All projects thread list: waiting, unread, working, held, then recent. */
export function FleetThreadList({ fleet, now, open, filter }: { fleet: FleetThreads; now: number; open: Open; filter: UnreadFilter }) {
  const groups = fleetGroups(fleet.threads);
  const unread = fleet.threads.filter(row => row.unread);
  return <section aria-label="Threads in every project" className="flex flex-col gap-2 max-md:pt-2">
    <div className="flex min-h-7 items-center gap-2 px-2">
      <h2 className="flex-1 text-sm font-bold text-foreground">Threads</h2>
      <UnreadCount count={fleet.unread} filter={filter}/>
    </div>
    {filter.on ? unread.length > 0 ? <ul className="flex flex-col">{unread.map(row => <FleetRow key={row.project + row.id} row={row} now={now} open={open}/>)}</ul>
      : <p className="px-2 text-sm text-muted-foreground">No unread threads.</p>
      : FLEET_GROUPS.map(([id, label]) => <FleetGroup key={id} id={id} label={label} rows={groups[id]} now={now} open={open}/>)}
  </section>;
}

/** Home's threads: the ones no session card above already shows, unread first, with the count that opens the unread list. A phone adds the search and the way to every thread. */
export function RecentThreads({ fleet, now, open, filter, search, openAll }: { fleet: FleetThreads; now: number; open: Open; filter: UnreadFilter; search?: ReactNode; openAll?: () => void }) {
  const quiet = fleet.threads.filter(row => !row.state);
  const rows = [...quiet.filter(row => row.unread || row.helpersFailed), ...quiet.filter(row => !row.unread && !row.helpersFailed)].slice(0, RECENT_ON_HOME);
  if (!rows.length && !fleet.unread && !(openAll && fleet.threads.length)) return null;
  return <section aria-label="Recent threads" data-recent-threads>
    <div className="flex items-center gap-2 pb-2">
      <h2 className="flex-1 text-lg font-bold">Recent threads</h2>
      {search}
      <UnreadCount count={fleet.unread} filter={filter}/>
    </div>
    {(rows.length > 0 || openAll) && <ul className="flex flex-col divide-y border-y [&_button]:rounded-md [&_button]:px-0 [&_button]:py-3">
      {rows.map(row => <FleetRow key={row.project + row.id} row={row} now={now} open={open}/>)}
      {openAll && <li><button type="button" onClick={openAll} className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left text-sm font-medium hover:bg-accent">
        <span className="flex-1">All threads</span><ChevronRight aria-hidden className="size-4"/>
      </button></li>}
    </ul>}
  </section>;
}

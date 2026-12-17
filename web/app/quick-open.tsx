"use client";
// The Cmd-J palette, and the phone's Search tab: every project's threads in one list, ranked for the operator (web/lib/quick-open.ts).
import { useEffect, useMemo, useState } from "react";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@ui-sdk/react/command";
import { Dialog, DialogBackdrop, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { Search } from "lucide-react";
import { quickOpenRank, quickOpenRows, type QuickOpenRow } from "@/lib/quick-open";

const PANEL = "inset-0 m-auto h-fit max-h-[85dvh] w-[min(34rem,calc(100vw-2rem))] flex-col rounded-xl bg-popover p-4 text-sm text-popover-foreground shadow-raised outline-none backdrop:bg-black/40";
const ROW = "flex min-h-9 cursor-pointer items-center gap-2 rounded-md px-2 data-highlighted:bg-accent max-sm:min-h-11";

const keyOf = (row: QuickOpenRow) => row.project + "\n" + row.id;

/** What a row shows about its state: its rank's name, or Working for a thread a session is running in. */
function statusOf(row: QuickOpenRow) {
  const rank = quickOpenRank(row);
  if (rank === 0) return "Needs you";
  if (rank === 1) return "Failed";
  if (rank === 2) return "Done";
  return row.group === "working" ? "Working" : "Idle";
}

export function QuickOpen({ rows, open, setOpen, attention, pick }: {
  rows: QuickOpenRow[]; open: boolean; setOpen: (open: boolean) => void; attention: number; pick: (row: QuickOpenRow) => void;
}) {
  const [query, setQuery] = useState("");
  const shown = useMemo(() => quickOpenRows(rows, query), [rows, query]);
  const byKey = useMemo(() => new Map(shown.map(row => [keyOf(row), row])), [shown]);
  // A closed palette starts its next search empty, whether it closed on a pick or a dismissal.
  useEffect(() => { if (!open) setQuery(""); }, [open]);
  return <Dialog open={open} onOpenChange={setOpen} presentation="auto">
    <DialogBackdrop/>
    <DialogContent className={PANEL}>
      <DialogTitle className="text-base font-semibold">Jump to a thread</DialogTitle>
      <DialogDescription className="mt-1 text-muted-foreground">
        {attention > 0 ? attention + " waiting on you across projects" : "Threads across every project"}
      </DialogDescription>
      <Command filter={false} query={query} onQueryChange={setQuery} onAction={value => { const row = byKey.get(value); if (row) pick(row); }}
        className="mt-3 flex min-h-0 flex-col gap-2">
        <div data-slot="row" className="flex min-h-9 items-center gap-2 rounded-md border px-2">
          <Search aria-hidden className="size-4 shrink-0 text-muted-foreground"/>
          <CommandInput aria-label="Search threads" placeholder="Project, thread, branch or #PR" className="min-w-0 flex-1 bg-transparent py-2 outline-none max-sm:py-3"/>
        </div>
        <CommandEmpty className="px-2 py-4 text-muted-foreground">{rows.length ? "No thread matches." : "No threads yet. Start one with New thread."}</CommandEmpty>
        <CommandList className="min-h-0 overflow-y-auto">
          {shown.map(row => <CommandItem key={keyOf(row)} value={keyOf(row)} className={ROW} data-quick-open-row={row.id}>
            <span className="min-w-0 flex-1 truncate">{row.title || row.branch || row.id}</span>
            <span className="shrink-0 truncate text-xs text-muted-foreground">{row.project}</span>
            <span className="shrink-0 text-xs font-medium text-muted-foreground" data-status={statusOf(row)}>{statusOf(row)}</span>
          </CommandItem>)}
        </CommandList>
      </Command>
    </DialogContent>
  </Dialog>;
}

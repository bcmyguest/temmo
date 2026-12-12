"use client";
// The composer's Start in pill: a new thread, or one of the project's open operator threads to join.
import { useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Listbox, ListboxItem, ListboxItemIndicator } from "@ui-sdk/react/listbox";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@ui-sdk/react/popover";
import { cn } from "@/lib/utils";
import { startInThreads } from "@/lib/threads";

type StartThread = { id: string; title?: string; status?: string; team?: boolean };

const NEW = "new";

/**
 * Where the start goes. Team threads are not offered: their run starts their members. One the operator already chose
 * (Add agent on a team thread) still names the pill, so the start goes where the header says.
 */
export function ThreadPill({ threads, thread, set }: { threads: StartThread[]; thread: string; set: (thread: string) => void }) {
  const [open, setOpen] = useState(false);
  const offered = startInThreads(threads) as StartThread[];
  const current = threads.find(item => item.id === thread);
  const label = current ? current.title || "Untitled" : "New thread";
  const value = !thread ? NEW : offered.some(item => item.id === thread) ? thread : null;
  const options = [{ id: NEW, title: "New thread" }, ...offered];
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger aria-label={"Thread: " + label} title={"Thread: " + label}
      className="flex h-7 min-w-0 shrink items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring data-open:bg-muted data-open:text-foreground">
      <span className="min-w-0 max-w-48 truncate font-medium text-foreground sm:max-w-72">{label}</span>
      <ChevronDown aria-hidden="true" className="size-3 shrink-0 opacity-60"/>
    </PopoverTrigger>
    <PopoverContent align="start" sideOffset={6} collisionPadding={8}
      className="z-50 max-h-80 w-72 overflow-y-auto rounded-xl border bg-popover p-1 text-popover-foreground shadow-md outline-hidden">
      <PopoverTitle className="px-2 pb-0.5 pt-1.5 text-xs font-medium text-muted-foreground">Start in</PopoverTitle>
      <Listbox aria-label="Thread" activation="manual" value={value}
        onValueChange={next => { if (typeof next === "string") { set(next === NEW ? "" : next); setOpen(false); } }}>
        {options.map(option => <ListboxItem key={option.id} value={option.id}
          className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm outline-hidden max-md:min-h-11 hover:bg-accent hover:text-accent-foreground data-highlighted:bg-accent data-highlighted:text-accent-foreground">
          <span className={cn("min-w-0 flex-1 truncate", option.id === NEW && "font-medium")}>{option.title || "Untitled"}</span>
          <ListboxItemIndicator><Check aria-hidden="true" className="size-3.5 shrink-0 text-primary"/></ListboxItemIndicator>
        </ListboxItem>)}
      </Listbox>
    </PopoverContent>
  </Popover>;
}

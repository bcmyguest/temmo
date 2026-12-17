"use client";
// The composer's pill controls: the round pill trigger, its menu heading, and the Start in picker (docs/threads.md "Naming").
import { useState, type ComponentProps, type ReactNode } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { startableThreads, type Thread } from "@/lib/thread-groups";

/** The round button at a pill row's start; the popover it opens carries the choices. */
export function Pill({ open, label, className, children, ...props }: ComponentProps<"button"> & { open: boolean; label: string; children?: ReactNode }) {
  return <PopoverTrigger asChild>
    <button type="button" aria-label={label} title={label} {...props}
      className={cn("flex h-7 min-w-0 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground disabled:pointer-events-none disabled:opacity-50",
        open && "bg-muted text-foreground", className)}>
      {children}
      <ChevronDown className="size-3 shrink-0 opacity-60"/>
    </button>
  </PopoverTrigger>;
}

/** A menu heading above a run of rows. */
export function MenuLabel({ children }: { children: ReactNode }) {
  return <p className="px-2 pb-0.5 pt-1.5 text-xs font-medium text-muted-foreground">{children}</p>;
}

/** Where the start goes: a new thread, or one of the project's operator threads (the agent joins its worktree); team run threads are not offered. */
export function ThreadPill({ threads, thread, set }: { threads: Thread[]; thread: string; set: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const current = threads.find(item => item.id === thread);
  const label = current ? current.title || "Untitled" : "New thread";
  const options: { id: string; title?: string }[] = [{ id: "", title: "New thread" }, ...startableThreads(threads)];
  return <Popover open={open} onOpenChange={setOpen}>
    <Pill open={open} label={"Thread: " + label} className="min-w-0 shrink">
      <span className="min-w-0 max-w-48 truncate font-medium text-foreground sm:max-w-72">{label}</span>
    </Pill>
    <PopoverContent className="max-h-80 w-72 overflow-y-auto">
      <MenuLabel>Start in</MenuLabel>
      <div role="listbox" aria-label="Thread">
        {options.map(option => <button type="button" role="option" aria-selected={option.id === thread} key={option.id || "new"}
          onClick={() => { set(option.id); setOpen(false); }}
          className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm outline-hidden hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent">
          <span className={cn("min-w-0 flex-1 truncate", !option.id && "font-medium")}>{option.id ? option.title || "Untitled" : "New thread"}</span>
          {option.id === thread && <Check className="size-3.5 shrink-0 text-primary"/>}
        </button>)}
      </div>
    </PopoverContent>
  </Popover>;
}

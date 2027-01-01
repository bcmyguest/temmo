"use client";
import { SquareArrowOutUpRight } from "lucide-react";
import { cn } from "@/lib/utils";

/** Small "Go to agent" button used wherever an agent or subagent is referenced. */
export function GoToAgent({ label = "Go to agent", onClick, className }) {
  return <button type="button" data-tap aria-label={label} title={label} onClick={event => { event.stopPropagation(); onClick(); }}
    className={cn("inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground", className)}>
    <SquareArrowOutUpRight className="size-3.5"/>
  </button>;
}

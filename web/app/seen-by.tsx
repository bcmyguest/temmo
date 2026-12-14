"use client";
// "Seen by N" under a project chat message: the count of sessions that read it, and on tap the sessions themselves.
import { ChevronDown } from "lucide-react";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import { cn } from "@/lib/utils";

export function SeenBy({ readers, label, className }: { readers: string[]; label: (address: string) => string; className?: string }) {
  const count = readers.length;
  return <Collapsible data-seen-by={count} disabled={count === 0} className={cn("min-w-0 text-xs text-muted-foreground", className)}>
    <CollapsibleTrigger className="inline-flex items-center gap-1 rounded-md px-1 py-0.5 hover:text-foreground">
      <span>Seen by {count}</span>
      {count > 0 && <ChevronDown aria-hidden className="size-3"/>}
    </CollapsibleTrigger>
    <CollapsiblePanel>
      <ul aria-label="Seen by" className="flex flex-wrap gap-1 pt-1">
        {readers.map(reader => <li key={reader} title={reader} className="rounded-md bg-muted px-1.5 py-0.5 font-mono">{label(reader)}</li>)}
      </ul>
    </CollapsiblePanel>
  </Collapsible>;
}

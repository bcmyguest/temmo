"use client";
// The "Seen by N" mark under a project-chat message: a count that expands to the sessions that read it.
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import { ChevronRight } from "lucide-react";
import { shortAddress } from "@/lib/listening";

export function SeenBy({ readers }: { readers: string[] }) {
  const count = readers.length;
  if (!count) return <span data-seen-by={0} className="text-xs text-muted-foreground">Seen by 0</span>;
  return <Collapsible data-seen-by={count} className="group/seen text-xs text-muted-foreground">
    <CollapsibleTrigger className="inline-flex max-md:min-h-11 items-center gap-1 rounded-md px-1 hover:text-foreground">
      <ChevronRight aria-hidden className="size-3 shrink-0 transition-transform group-data-[open]/seen:rotate-90 motion-reduce:transition-none"/>
      Seen by {count}
    </CollapsibleTrigger>
    <CollapsiblePanel>
      <ul aria-label="Seen by" className="flex flex-col gap-0.5 pl-4 pt-1">
        {readers.map(reader => <li key={reader} title={reader} className="font-mono">{shortAddress(reader)}</li>)}
      </ul>
    </CollapsiblePanel>
  </Collapsible>;
}

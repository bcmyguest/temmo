"use client";
// The project chat's live list of listening agents: the online sessions that poll the channel, shown as a count that expands to their names.
import { ChevronDown } from "lucide-react";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";

export function ListeningAgents({ ids, label }: { ids: string[]; label: (id: string) => string }) {
  return <Collapsible data-listening={ids.length} className="mx-auto w-full max-w-3xl px-3 text-sm">
    <CollapsibleTrigger className="inline-flex items-center gap-1.5 rounded-md px-1 py-0.5 text-xs text-muted-foreground hover:text-foreground">
      <span aria-hidden className={ids.length ? "size-1.5 rounded-full bg-emerald-600" : "size-1.5 rounded-full bg-muted-foreground"}/>
      <span>Listening · {ids.length}</span>
      <ChevronDown aria-hidden className="size-3"/>
    </CollapsibleTrigger>
    <CollapsiblePanel>
      {ids.length > 0
        ? <ul aria-label="Listening agents" className="flex flex-wrap gap-1 pb-1 pt-1">
          {ids.map(id => <li key={id} title={id} className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-xs">{label(id)}</li>)}
        </ul>
        : <p className="py-1 text-xs text-muted-foreground">No agent is listening to project chat.</p>}
    </CollapsiblePanel>
  </Collapsible>;
}

"use client";
// The project chat's live list of listening sessions: online sessions whose hook or inbox reads the channel
// (docs/phone-ui.md "Listening and seen by"). One row with the count; expanding it names each session.
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import { ChevronRight } from "lucide-react";
import { listeningAgents, shortAddress } from "@/lib/listening";

type AgentRow = { id?: string; peer?: string; session?: string; online?: boolean };

export function ListeningAgents({ agents }: { agents: AgentRow[] }) {
  const listening = listeningAgents(agents);
  if (!listening.length) return <p role="status" data-listening={0} className="mx-auto w-full max-w-3xl px-3 text-sm text-muted-foreground">No agent is listening to the project chat.</p>;
  return <Collapsible data-listening={listening.length} className="group/listening mx-auto w-full max-w-3xl rounded-xl border bg-card text-sm">
    <CollapsibleTrigger className="flex min-h-11 w-full items-center gap-2 rounded-xl px-3 text-left hover:bg-accent">
      <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[open]/listening:rotate-90 motion-reduce:transition-none"/>
      <span className="flex-1">Listening to the project chat</span>
      <span className="tabular-nums text-muted-foreground">{listening.length}</span>
    </CollapsibleTrigger>
    <CollapsiblePanel>
      <ul aria-label="Listening agents" className="flex flex-col gap-1 px-3 pb-3 pl-9">
        {listening.map(agent => <li key={agent.id} title={agent.id} className="truncate font-mono text-xs">{shortAddress(agent.id)}</li>)}
      </ul>
    </CollapsiblePanel>
  </Collapsible>;
}

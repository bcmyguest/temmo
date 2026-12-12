"use client";
// Project chat's audience: who is listening now (online sessions) and who has seen each post (bus read receipts).
import { Popover, PopoverContent, PopoverDescription, PopoverTitle, PopoverTrigger } from "@ui-sdk/react/popover";
import { listeningAgents } from "../../lib/project-chat";
import { shortName, type Agent } from "@/lib/thread-groups";
import { cn } from "@/lib/utils";
import { Dot, short } from "./chat-shared";

const PANEL = "z-50 max-h-(--available-height) w-72 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-xl bg-popover p-1 text-sm text-popover-foreground shadow-raised outline-none";
const ROW = "flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left hover:bg-accent active:bg-accent/70 focus-visible:-outline-offset-2";

export const seenLabel = (count: number) => count === 0 ? "Not seen yet" : "Seen by " + count + (count === 1 ? " agent" : " agents");

function Readers({ ids, agents, open, online }: { ids: string[]; agents: Agent[]; open: (address: string) => void; online?: boolean }) {
  const byId = new Map(agents.map(agent => [agent.id, agent]));
  return <ul className="pt-1">
    {ids.map(id => {
      const name = shortName(byId.get(id)) || short(id) || id;
      return <li key={id}>
        {id.includes("#") ? <button type="button" className={ROW} aria-label={"Open " + id} title={id} onClick={() => open(id)}>
          {online && <Dot online/>}<span className="min-w-0 flex-1 truncate">{name}</span>
          <span className="shrink-0 text-xs text-muted-foreground">{id.split("#")[0]}</span>
        </button> : <span className="flex min-h-11 items-center px-2" title="Read by a peer without a session label">{id}</span>}
      </li>;
    })}
  </ul>;
}

export function SeenBy({ readers, agents, open }: { readers?: string[]; agents: Agent[]; open: (address: string) => void }) {
  if (!Array.isArray(readers)) return null;
  const label = seenLabel(readers.length);
  if (readers.length === 0) return <span data-seen-by="0">{label}</span>;
  return <Popover>
    <PopoverTrigger data-tap data-seen-by={readers.length} className="cursor-pointer rounded-md px-0.5 underline-offset-2 hover:text-foreground hover:underline data-open:text-foreground">{label}</PopoverTrigger>
    <PopoverContent align="start" className={PANEL}>
      <PopoverTitle className="px-2 pt-1.5 text-sm font-medium">{label}</PopoverTitle>
      <PopoverDescription className="px-2 text-xs text-muted-foreground">Sessions that took this post at a hook or an inbox read.</PopoverDescription>
      <Readers ids={readers} agents={agents} open={open}/>
    </PopoverContent>
  </Popover>;
}

export function ListeningAgents({ agents, open }: { agents: Agent[]; open: (address: string) => void }) {
  const ids = listeningAgents(agents);
  const label = ids.length === 0 ? "No agents listening" : ids.length + " listening";
  return <Popover>
    <PopoverTrigger data-listening={ids.length} title="Agents that read project chat now"
      className={cn("flex min-h-11 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-sm hover:bg-accent data-open:bg-accent", ids.length === 0 && "text-muted-foreground")}>
      <Dot online={ids.length > 0}/>{label}
    </PopoverTrigger>
    <PopoverContent align="end" className={PANEL}>
      <PopoverTitle className="px-2 pt-1.5 text-sm font-medium">Listening to project chat</PopoverTitle>
      <PopoverDescription className="px-2 text-xs text-muted-foreground">{ids.length === 0
        ? "No session is online, so a post here waits until one starts or reads its inbox."
        : "Online sessions. Each takes new posts at its next hook or inbox read."}</PopoverDescription>
      {ids.length > 0 && <Readers ids={ids} agents={agents} open={open} online/>}
    </PopoverContent>
  </Popover>;
}

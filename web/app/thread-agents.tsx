"use client";
// The thread chat's agent strip: one chip per session in the thread, lead first, between the thread it helps and its helpers.
import { STATE_LABELS, sessionState } from "@/lib/session-state";
import { shortName, type Agent, type Thread } from "@/lib/thread-groups";
import { cn } from "@/lib/utils";
import { AgentName } from "./agent-mark";
import { CompareAttempts, type Comparing } from "./compare-attempts";
import { Dot } from "./chat-shared";
import { HelperChips, ParentChip, type OpenThread } from "./helper-threads";

type StripProps = { thread?: Thread; agents: Agent[]; now: number; open: (session: string) => void; openThread?: OpenThread };

/** The thread chat's top: its attempts at one task when it holds a comparison, under the strip of its agents. */
export function ThreadAgents({ comparing, project, compare, ...strip }: StripProps & { comparing?: Comparing; project?: string; compare?: () => void }) {
  return <><AgentStrip {...strip}/>{comparing && project && compare && <CompareAttempts comparing={comparing} project={project} thread={strip.thread?.id ?? ""} listed={strip.thread} compare={compare} now={strip.now} open={strip.open}/>}</>;
}

function AgentStrip({ thread, agents, now, open, openThread }: StripProps) {
  const byId = new Map(agents.map(agent => [agent.id, agent]));
  const ids = thread?.sessions || [];
  const ordered = thread?.leadSession && ids.includes(thread.leadSession) ? [thread.leadSession, ...ids.filter(id => id !== thread.leadSession)] : ids;
  const shown = ordered.map(id => byId.get(id)).filter((agent): agent is Agent => Boolean(agent));
  if (!shown.length && !thread?.parent?.title && !thread?.helpers?.length) return null;
  return <nav aria-label="Agents in this thread" className="dark shrink-0 bg-sidebar pb-1 text-foreground">
    <ul className="mx-auto flex w-full max-w-3xl gap-1.5 overflow-x-auto px-3 py-1.5">
      {openThread && <ParentChip parent={thread?.parent} open={openThread}/>}
      {shown.map(agent => {
        const name = shortName(agent, thread?.title) || agent.id;
        const state = agent.gone ? "offline" : sessionState(agent, now);
        return <li key={agent.id} className="shrink-0">
          <button type="button" data-thread-agent={agent.id} onClick={() => open(agent.id)}
            aria-label={"Open " + name + (agent.gone ? " (ended)" : " (" + STATE_LABELS[state] + ")")} title={agent.id}
            className={cn("flex min-h-9 max-md:min-h-11 items-center gap-1.5 rounded-full border px-2.5 text-sm hover:bg-accent", agent.runName ? "max-w-80" : "max-w-56", agent.gone && "text-muted-foreground")}>
            <Dot state={state} silent/>
            <AgentName address={agent.id} name={name}/>
            {agent.id === thread?.leadSession && <span className="shrink-0 text-xs text-muted-foreground">lead</span>}
            {agent.movedTo && <span className="shrink-0 text-xs text-muted-foreground">now in project {agent.movedTo}</span>}
          </button>
        </li>;
      })}
      {openThread && <HelperChips helpers={thread?.helpers} open={openThread}/>}
    </ul>
  </nav>;
}

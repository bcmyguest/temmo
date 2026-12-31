// A thread row's agent line: the lead session's model or harness with its state, and the session address for the row menu.
import { MenuItem } from "@ui-sdk/react/menu";
import { HARNESS_LABELS } from "@/lib/new-session";
import { STATE_LABELS, sessionState } from "@/lib/session-state";
import type { Agent, ThreadRow } from "@/lib/thread-groups";
import { Dot } from "./chat-shared";

/** The thread's lead session, else its first live one, else the first listed. */
export function leadAgent(row: ThreadRow, sessions: Agent[]): Agent | undefined {
  return sessions.find(agent => agent.id === row.leadSession) ?? sessions.find(agent => !agent.gone) ?? sessions[0];
}

/** A session's name: its model, else its harness's label; the raw address never shows. */
export function agentLabel(id: string, model?: unknown): string {
  const harness = id.split("#")[0];
  return (typeof model === "string" && model) || (HARNESS_LABELS as Record<string, string>)[harness] || harness;
}

/** The lead session's model, or its harness name, then its state; empty when the thread holds no session. */
export function ThreadAgentLine({ agent, now }: { agent?: Agent; now: number }) {
  if (!agent) return null;
  const state = sessionState(agent, now);
  const text = [agentLabel(agent.id, agent.model), STATE_LABELS[state]].join(" · ");
  return <span data-agent-line className="flex min-w-0 flex-1 items-center gap-1.5" title={agent.id}>
    <Dot state={state} silent/>
    <span className="min-w-0 truncate">{text}</span>
  </span>;
}

/** The lead session's address, kept in the row menu as the one place the raw address shows. */
export function ThreadAddress({ row }: { row: ThreadRow }) {
  const address = row.leadSession || row.sessions?.[0];
  return address ? <MenuItem disabled className="flex min-h-9 items-center break-all px-2 font-mono text-xs text-muted-foreground">{address}</MenuItem> : null;
}

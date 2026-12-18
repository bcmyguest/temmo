// Who hears the project chat and who has read each message (docs/phone-ui.md "Listening and seen by").
// Pure helpers shared by the UI server (web/server/ui.ts) and the chat components.

/** A session that hears the project chat now. */
export type Listener = { id: string; peer: string; session: string };

type AgentRow = { id?: unknown; peer?: unknown; session?: unknown; online?: unknown };

/** Online sessions with a session label, each once, sorted by address. A session-less or offline row does not listen. */
export function listeningAgents(agents: AgentRow[]): Listener[] {
  const found = new Map<string, Listener>();
  for (const agent of agents) {
    if (agent.online !== true || typeof agent.id !== "string" || typeof agent.peer !== "string" || typeof agent.session !== "string") continue;
    if (!found.has(agent.id)) found.set(agent.id, { id: agent.id, peer: agent.peer, session: agent.session });
  }
  return [...found.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/** The readers of a message, sorted. Each reader is peer#session, or the peer alone for a receipt without a session. */
export function seenBy(reads: Map<string, Set<string>> | undefined, id: string): string[] {
  return [...(reads?.get(id) ?? [])].sort();
}

/** An address shortened for a chip: the peer and the first characters of the session label. */
export function shortAddress(address: string): string {
  return address.includes("#") ? address.slice(0, address.indexOf("#") + 9) : address;
}

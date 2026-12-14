/**
 * Project chat's "seen by" and listening lists, from the bus read receipts (lib/receipts.ts) and the agent list.
 * A read counts when a hook or a claimed inbox read publishes its receipt; a peek publishes none, so it never counts.
 */

/** The readers of message id, as addresses ("peer#session", or "peer" without a session), each once, in address order. */
export function seenBy(reads: Map<string, Set<string>> | undefined, id: string, { exclude = [] }: { exclude?: string[] } = {}): string[] {
  const skip = new Set(exclude);
  return [...(reads?.get(id) ?? [])].filter(reader => !skip.has(reader.split("#")[0])).sort();
}

/** The ids of the agents listening to project chat: the online sessions, in address order. */
export function listeningAgents(agents: Array<{ id: string; online?: boolean }>): string[] {
  return agents.filter(agent => agent.online).map(agent => agent.id).sort();
}

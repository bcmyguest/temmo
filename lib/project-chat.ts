/** Project chat's listening list: the online registered sessions that read the channel (no imports, so the browser bundle uses it too). */

export type ListeningRow = { id: string; registered?: boolean; online?: boolean; session?: string };

/** Addresses of the sessions listening to project chat, sorted; offline, unregistered and peer-only rows are left out. */
export function listeningAgents(agents: ListeningRow[]): string[] {
  return agents
    .filter(agent => agent.online === true && agent.registered === true && typeof agent.session === "string" && agent.session !== "")
    .map(agent => agent.id)
    .sort((a, b) => a.localeCompare(b));
}

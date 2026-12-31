// The snapshot's thread fields: the project's threads with their helpers linked, and the capped list of every project.
import { capFleet, projectFleet, type FleetThreads } from "../lib/fleet-threads.ts";
import { linkHelpers } from "../lib/helper-threads.ts";
import type { Agent, Thread } from "../lib/thread-groups.ts";

type Shown = { project: string; threads: Thread[]; agents: Agent[]; items: Parameters<typeof projectFleet>[3] };

export type ThreadFields = { threads: Thread[]; fleetThreads: FleetThreads };

/** threads and fleetThreads for one viewer of `project`; a project that is not shown keeps its threads as stored. */
export function threadFields(project: string, stored: Thread[], shown: Shown[], now = Date.now()): ThreadFields {
  const { threads, fleet } = linkHelpers(shown.map(item => ({ project: item.project, threads: item.threads, rows: projectFleet(item.project, item.threads, item.agents, item.items, now) })));
  return { threads: threads.get(project) || stored, fleetThreads: capFleet(fleet) };
}

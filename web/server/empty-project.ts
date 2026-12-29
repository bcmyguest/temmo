// A machine with no project yet: the UI starts, and its views read one empty project until the first is added.
import { stateDir } from "../../lib/config.ts";

type Configured = { enabled?: boolean; project?: string; peer?: string; reason?: string };

/** The enabled configs. One that names a project or a peer but is disabled stops the start and says why. */
export function startableConfigs<T extends Configured>(configs: T[]): T[] {
  for (const item of configs) if (!item.enabled && (item.project || item.peer)) throw new Error(item.reason);
  return configs.filter((item) => item.enabled);
}

/** Never joins the projects map, so no sidebar, count or list shows it. */
export function emptyProject(env: NodeJS.ProcessEnv) {
  return {
    cfg: { project: "", peers: [], stateDir: stateDir(env) },
    operator: { peer: "operator" },
    hub: { open: () => Promise.resolve(), events: () => [], held: () => [], history: { events: () => [], cleared: () => 0 } },
    statuses: new Map(), wakes: new Map(), inboxes: new Map(),
    topic: "", status: "", activity: "", receipts: "",
  };
}

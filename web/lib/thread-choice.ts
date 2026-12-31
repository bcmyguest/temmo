// The rows of the New conversation screen's thread sheet (docs/phone-ui.md "Start a session from the phone").
import { helpersIn } from "./helper-threads.ts";
import { isWorking } from "./session-state.js";
import { threadGroups, type Agent, type OperatorTask, type Thread, type ThreadRow } from "./thread-groups.ts";
import { lastUsedAt } from "./threads.js";

export type ChoiceGroupId = "waiting" | "working" | "quiet" | "finished";
export type ThreadChoice = { id: string; title: string; state: string; at: number; agents: string; where: string; isBranch: boolean; unread: boolean };
export type ChoiceGroup = { id: ChoiceGroupId; label: string; rows: ThreadChoice[] };
type Input = { threads: Thread[]; agents: Agent[]; tasks?: OperatorTask[]; now: number; branches?: ReadonlyMap<string, string>; query?: string };

const GROUPS: [ChoiceGroupId, string][] = [["waiting", "Waiting on you"], ["working", "Working"], ["quiet", "Quiet"], ["finished", "Finished"]];
const GROUP_OF = new Map<string, ChoiceGroupId>(Object.entries({ waiting: "waiting", working: "working", settled: "finished", snoozed: "finished" }));
const WORDS = new Map(Object.entries({ waiting: "Waiting on you", working: "Working", settled: "Finished", snoozed: "Snoozed" }));

/** "3 agents, 1 running": the sessions the server knows, and those with a live turn. */
function agentsText(row: ThreadRow, now: number): string {
  const known = row.agents.filter(agent => !agent.gone);
  const running = known.filter(agent => isWorking(agent, now)).length;
  const helpers = helpersIn(row, "working");
  return [known.length ? `${known.length} agent${known.length === 1 ? "" : "s"}` : "No agents", running && `${running} running`,
    helpers && `${helpers} helper${helpers === 1 ? "" : "s"} running`].filter(Boolean).join(", ");
}

/** The open threads by state, newest activity first; branches holds the branch each worktree is on, by folder. */
export function threadChoices({ threads, agents, tasks = [], now, branches = new Map(), query = "" }: Input): ChoiceGroup[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = new Map<ChoiceGroupId, ThreadChoice[]>(GROUPS.map(([id]) => [id, []]));
  for (const row of Object.values(threadGroups(threads, agents, now, tasks)).flat()) {
    if (row.shown === "archived") continue;
    const branch = branches.get(row.worktree || "") || row.branch || "";
    const text = [row.title, row.purpose, branch].join(" ").toLowerCase();
    if (!words.every(word => text.includes(word))) continue;
    found.get(GROUP_OF.get(row.shown) || "quiet")?.push({
      id: row.id, title: row.title || row.purpose || "Untitled", at: lastUsedAt(row, row.agents), agents: agentsText(row, now), unread: row.unread === true,
      state: row.failed && row.shown !== "waiting" && row.shown !== "working" ? "Failed" : WORDS.get(row.shown) || "Quiet",
      where: branch || (row.worktree || "").split("/").filter(Boolean).pop() || "", isBranch: Boolean(branch),
    });
  }
  return GROUPS.map(([id, label]) => ({ id, label, rows: (found.get(id) || []).sort((a, b) => b.at - a.at) })).filter(group => group.rows.length);
}

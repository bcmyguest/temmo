// The threads of every project in one capped list, for the All projects sidebar and Home (docs/threads.md "Every project").
import { sessionState } from "./session-state.js";
import { needsYou, threadGroups, type Agent, type OperatorTask, type Thread } from "./thread-groups.ts";
import { BELL_CAP, lastActivityOf } from "./thread-unread.js";

export type FleetState = "waiting" | "working" | "afk" | "";
export type FleetThread = {
  id: string; project: string; title: string; state: FleetState; unread: boolean; harnesses: string[];
  // The newest post or run event, which decides unread, and the time the row sorts by and shows.
  activityAt: number; at: number;
};
export type FleetThreads = { threads: FleetThread[]; unread: number };
export type FleetGroupId = "waiting" | "unread" | "working" | "afk" | "recent";
type WaitingItem = { kind?: string; from?: string; owner?: string };

// In the order the operator acts on them; a thread shows once, in the first group it fits.
export const FLEET_GROUPS: [FleetGroupId, string][] = [
  ["waiting", "Waiting on you"], ["unread", "Unread"], ["working", "Working"], ["afk", "AFK hold"], ["recent", "Recent"],
];
const RECENT = 10;

/** One project's threads as fleet rows; archived ones stay out unless one waits. items is what waits on the operator there. */
export function projectFleet(project: string, threads: Thread[], agents: Agent[], items: WaitingItem[], now: number): FleetThread[] {
  const asking = new Set(items.filter(item => item.kind !== "TaskQuestion").map(item => item.from));
  const known = agents.map(agent => asking.has(agent.id) ? { ...agent, waiting: true } : agent);
  const tasks: OperatorTask[] = items.filter(item => item.kind === "TaskQuestion").map(item => ({ owner: item.owner, question: { by: item.from } }));
  return Object.values(threadGroups(threads, known, now, tasks)).flat().filter(row => row.shown !== "archived").map(row => {
    const activityAt = lastActivityOf(row, row.agents);
    // An AFK hold waits for the operator with nothing to answer, so it is not Waiting on you.
    const held = row.agents.some(agent => sessionState(agent, now) === "afk")
      && !row.agents.some(agent => needsYou({ ...agent, afkHold: false }, tasks, now));
    return {
      id: row.id, project, title: row.title || row.branch || row.id, harnesses: row.harnesses, activityAt, at: Math.max(activityAt, row.updatedAt || 0),
      state: held ? "afk" : row.shown === "waiting" ? "waiting" : row.shown === "working" ? "working" : "",
      unread: row.status !== "archived" && row.unread === true,
    };
  });
}

type Card = { id: string; registered?: boolean; seenAt?: number };

/** cards, each that another project recorded later with that project as movedTo: a session that changed project keeps a record in both. */
export function markMoved<T extends Card>(cards: T[], others: { project: string; cards: Card[] }[]): (T & { movedTo?: string })[] {
  const newest = new Map(cards.filter(card => card.registered).map(card => [card.id, card.seenAt || 0]));
  const moved = new Map<string, string>();
  for (const { project, cards: theirs } of others) {
    for (const card of theirs) {
      const seen = newest.get(card.id);
      if (seen === undefined || !card.registered || (card.seenAt || 0) <= seen) continue;
      newest.set(card.id, card.seenAt || 0);
      moved.set(card.id, project);
    }
  }
  return cards.map(card => moved.has(card.id) ? { ...card, movedTo: moved.get(card.id) } : card);
}

/** What the snapshot sends: every thread with a state, the newest unread ones, a few recent ones, and the full unread count. */
export function capFleet(rows: FleetThread[]): FleetThreads {
  const sorted = [...rows].sort((a, b) => b.at - a.at);
  const unread = sorted.filter(row => row.unread);
  const rest = sorted.filter(row => !row.state && !row.unread);
  const kept = new Set([...sorted.filter(row => row.state), ...unread.slice(0, BELL_CAP), ...rest.slice(0, RECENT)]);
  return { threads: sorted.filter(row => kept.has(row)), unread: unread.length };
}

/** The fleet as this browser shows it: a thread it opened after the newest activity reads before the server says so. */
export function readFleet(fleet: FleetThreads | undefined, opened: Record<string, number>): FleetThreads {
  if (!fleet) return { threads: [], unread: 0 };
  let read = 0;
  const threads = fleet.threads.map(row => {
    if (!row.unread || !(opened[row.id] >= row.activityAt)) return row;
    read++;
    return { ...row, unread: false };
  });
  return { threads, unread: fleet.unread - read };
}

export function fleetGroups(threads: FleetThread[]): Record<FleetGroupId, FleetThread[]> {
  const groups: Record<FleetGroupId, FleetThread[]> = { waiting: [], unread: [], working: [], afk: [], recent: [] };
  for (const row of threads) groups[row.state === "waiting" ? "waiting" : row.unread ? "unread" : row.state || "recent"].push(row);
  return groups;
}

export type LiveGroup = { id: "waiting" | "working"; label: string; rows: FleetThread[] };
// What the operator last saw of a waiting thread: the visits in order, and its newest activity then.
export type Visit = { order: number; activityAt: number };
export const fleetKey = (row: Pick<FleetThread, "project" | "id">) => row.project + "/" + row.id;

/** The live threads for a switch: the longest wait first, the working ones by project and title so a row stays put. */
export function liveThreads(threads: FleetThread[]): LiveGroup[] {
  const byName = (a: FleetThread, b: FleetThread) => a.project.localeCompare(b.project) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id);
  const of = (state: FleetState) => threads.filter(row => row.state === state).sort((a, b) => (state === "waiting" ? a.at - b.at : 0) || byName(a, b));
  return [{ id: "waiting" as const, label: "Waiting on you", rows: of("waiting") }, { id: "working" as const, label: "Working", rows: of("working") }].filter(group => group.rows.length);
}

/** The waiting thread to go to from here: one not seen since its newest activity, else the one visited longest ago. */
export function nextWaiting(waiting: FleetThread[], here: FleetThread | undefined, visits: ReadonlyMap<string, Visit>): FleetThread | undefined {
  const order = (row: FleetThread) => {
    const visit = visits.get(fleetKey(row));
    return visit && visit.activityAt >= row.activityAt ? visit.order : 0;
  };
  return waiting.filter(row => row !== here).reduce<FleetThread | undefined>((best, row) => best && order(best) <= order(row) ? best : row, undefined);
}

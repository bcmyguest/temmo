// The sidebar's thread groups, each row's harness marks, working time and short session names.
import { taskThreadTitle } from "../../lib/thread-purpose.ts";
import { ageOf } from "./age.js";
import { isWorking, sessionState } from "./session-state.js";
import { lastUsedAt, threadStatus } from "./threads.js";
import { isCrashed, waitingItems } from "./attention.js";
import { isUnread } from "./thread-unread.js";
import { helpersApart, helpersIn, isHelper, type HelperThread, type ParentThread } from "./helper-threads.ts";

export type Agent = {
  id: string; peer?: string; name?: string; identityName?: string; /** Its name in a comparison, where every run has the same task. */ runName?: string; generatedName?: boolean; gone?: boolean;
  movedTo?: string; openCallAt?: number; turnStartAt?: number; lastActivityAt?: number; lastMessageAt?: number; [key: string]: unknown;
};
export type ThreadPr = { id?: string; number?: number; url?: string; state?: string; head?: string; base?: string };
export type Thread = {
  id: string; title?: string; branch?: string; worktree?: string; baseRef?: string; status?: string; pinned?: boolean;
  leadSession?: string; sessions?: string[]; listeners?: { session: string; listening: boolean }[]; prs?: ThreadPr[]; createdAt?: number; updatedAt?: number;
  place?: string; purpose?: string; closedReason?: string | null; titleSource?: string | null; patternRun?: string | null;
  // The operator's last-opened time and the newest post another peer wrote (lib/thread-seen.ts, web/server/threads.ts).
  seenAt?: number | null; lastPostAt?: number | null; ownPostAt?: number | null;
  // The thread this one helps, and the helpers it shows inside itself with their full count (web/lib/helper-threads.ts).
  parentThreadId?: string | null; parent?: ParentThread; helpers?: HelperThread[]; helperCount?: number; helpersFailed?: number;
};
export type ThreadRow = Thread & { shown: string; agents: Agent[]; harnesses: string[]; failed?: string; unread?: boolean };
export type OperatorTask = { id?: string; title?: string; owner?: string; status?: string; question?: { by?: string; answer?: unknown } | null };
// A pattern run as the snapshot lists it (the last 20 runs); team and factory runs are pattern runs too.
export type PatternRun = { id: string; pattern?: string; status?: string; task?: string };
// One run under Automation: its name and state, whether a member waits on the operator, and its threads and members.
export type RunRow = { id: string; name: string; pattern: string; state: string; waiting: boolean; updatedAt: number; threads: ThreadRow[]; agents: Agent[] };
export type GroupId = "pinned" | "waiting" | "working" | "active" | "settled" | "snoozed" | "archived";

// Open groups first, in the order the operator acts on them; snoozed and archived start collapsed.
export const GROUPS: [GroupId, string][] = [
  ["waiting", "Waiting on you"], ["pinned", "Pinned"], ["working", "Working"], ["active", "Active"],
  ["settled", "Settled"], ["snoozed", "Snoozed"], ["archived", "Archived"],
];
export const COLLAPSED: GroupId[] = ["snoozed", "archived"];
// Settled threads past this many start collapsed behind their count.
export const SETTLED_OPEN = 5;
// Archive inactive takes threads untouched for this long whose sessions are all offline or ended.
export const INACTIVE_MS = 24 * 3_600_000;
const NAME_WORDS = 5;
const NAME_CHARS = 40;

export { taskThreadTitle };

/** True when a task holds a question the operator still has to answer. */
function asksOperator(task: OperatorTask): boolean {
  return Boolean(task.question && !task.question.answer && task.status !== "done");
}

/** True when a session waits on the operator: its state is waiting (session-state.js), or it asked or owns an unanswered task question. */
export function needsYou(agent: Agent, tasks: OperatorTask[], now: number): boolean {
  if (isCrashed(agent)) return false;
  return sessionState(agent, now) === "waiting" || tasks.some(task => asksOperator(task) && (task.question?.by === agent.id || task.owner === agent.id));
}

/** Each thread with its session cards, shown status and harnesses, placed in one group; Waiting on you comes before pinned, snoozed and archived. */
export function threadGroups(threads: Thread[] = [], agents: Agent[] = [], now: number, tasks: OperatorTask[] = []): Record<GroupId, ThreadRow[]> {
  const byId = new Map(agents.map(agent => [agent.id, agent]));
  const groups = Object.fromEntries(GROUPS.map(([id]) => [id, [] as ThreadRow[]])) as Record<GroupId, ThreadRow[]>;
  for (const thread of threads) {
    const sessions = (thread.sessions || []).map(id => byId.get(id)).filter((agent): agent is Agent => Boolean(agent));
    const own = threadStatus(thread.status, sessions, now, (thread.sessions || []).length, lastUsedAt(thread, sessions)) as string;
    // A helper at work means its parent's thread is at work.
    const status = (own === "active" || own === "settled") && helpersIn(thread, "working") > 0 ? "working" : own;
    const shown = sessions.some(agent => !agent.gone && needsYou(agent, tasks, now)) ? "waiting" : status;
    const harnesses = [...new Set((thread.sessions || []).map(id => byId.get(id)?.peer || id.split("#")[0]).filter(Boolean))];
    // A crashed run is Failed with its reason, never Waiting on you.
    const failed = sessions.find(agent => isCrashed(agent))?.offlineReason as string | undefined;
    const row = { ...thread, title: taskThreadTitle(thread.title, tasks), shown, agents: sessions, harnesses, unread: isUnread(thread, sessions), ...(failed ? { failed } : {}) };
    const group: GroupId = shown === "waiting" || shown === "archived" || shown === "snoozed" ? shown : thread.pinned ? "pinned"
      : (GROUPS.some(([id]) => id === shown) ? shown : "active") as GroupId;
    groups[group].push(row);
  }
  for (const rows of Object.values(groups)) rows.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return groups;
}

// My threads keeps the operator's groups, helpers the ones it shows apart; Automation holds one row per run; homes is the one
// thread each session is drawn in.
export type SidebarSections = { mine: Record<GroupId, ThreadRow[]>; helpers: ThreadRow[]; automation: RunRow[]; homes: Map<string, Thread> };

// The title a pattern run's thread carries before its session names it (lib/threads.ts RUN_TITLE).
const RUN_TITLE = /^run \S+$/;

/**
 * The sidebar's two sections. My threads: the operator's threads, grouped as threadGroups groups them. Automation: one row
 * per team, pattern or factory run (a thread with a patternRun), waiting runs first, then the newest. A run whose threads
 * are all archived leaves Automation unless a member waits; the waiting threads are the same ones threadGroups counts. A
 * helper leaves My threads for its parent's thread, unless it waits or is archived.
 */
export function sidebarSections(threads: Thread[] = [], agents: Agent[] = [], now: number, tasks: OperatorTask[] = [], runs: PatternRun[] = []): SidebarSections {
  const mine = threadGroups(threads.filter(thread => !thread.patternRun), agents, now, tasks);
  const helpers: ThreadRow[] = [];
  for (const [id] of GROUPS) {
    if (id === "waiting" || id === "archived") continue;
    helpers.push(...helpersApart(mine[id], threads));
    mine[id] = mine[id].filter(row => !isHelper(row));
  }
  const byRun = new Map<string, ThreadRow[]>();
  for (const row of Object.values(threadGroups(threads.filter(thread => thread.patternRun), agents, now, tasks)).flat()) {
    const id = String(row.patternRun);
    byRun.set(id, [...(byRun.get(id) || []), row]);
  }
  const known = new Map(runs.map(run => [run.id, run]));
  const automation: RunRow[] = [];
  for (const [id, rows] of byRun) {
    const waiting = rows.some(row => row.shown === "waiting");
    const shown = rows.filter(row => row.shown !== "archived");
    if (!waiting && !shown.length) continue;
    const lead = [...shown, ...rows].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];
    const run = known.get(id);
    const title = lead.title && !RUN_TITLE.test(lead.title) ? lead.title : "";
    const task = (run?.task || "").split("\n")[0].trim();
    automation.push({
      id, name: title || task || run?.pattern || id, pattern: run?.pattern || "", state: run?.status || lead.shown, waiting,
      updatedAt: Math.max(...rows.map(row => row.updatedAt || 0)), threads: rows, agents: rows.flatMap(row => row.agents),
    });
  }
  automation.sort((a, b) => Number(b.waiting) - Number(a.waiting) || b.updatedAt - a.updatedAt);
  return { mine, helpers, automation, homes: threadsBySession(threads) };
}

// The runner keeps a finished session online for its next message, so only its last activity says it is in use.
const idleInRunner = (agent: Agent, now: number, idleMs: number): boolean => agent.runnerStatus === "idle" && sessionState(agent, now) === "idle"
  && now - Math.max(agent.lastActivityAt || 0, agent.lastMessageAt || 0) > idleMs;

/**
 * Threads Archive inactive takes: not archived or pinned, updated over idleMs ago, and every listed session offline, ended,
 * gone or idle in the runner that long, with none failed or holding an open question. The daily idle archive sweep (lib/archive-idle.ts) shares this
 * rule with a period of its own; the sidebar's manual button keeps the 24 h default.
 */
export function inactiveThreads(threads: Thread[] = [], agents: Agent[] = [], now: number, tasks: OperatorTask[] = [], idleMs: number = INACTIVE_MS): Thread[] {
  const byId = new Map(agents.map(agent => [agent.id, agent]));
  const asked = new Set(tasks.filter(asksOperator).flatMap(task => [task.question?.by, task.owner]));
  return threads.filter(thread => thread.status !== "archived" && !thread.pinned && !thread.helpers?.some(helper => helper.state) && now - (thread.updatedAt || 0) > idleMs
    && (thread.sessions || []).every(id => {
      const agent = byId.get(id);
      if (asked.has(id)) return false;
      return !agent || (!isCrashed(agent) && waitingItems([agent], now).length === 0 && (agent.gone || sessionState(agent, now) === "offline" || idleInRunner(agent, now, idleMs)));
    }));
}

/** The thread each session belongs to, by session address. */
export function threadsBySession(threads: Thread[] = []): Map<string, Thread> {
  return new Map(threads.flatMap(thread => (thread.sessions || []).map((id): [string, Thread] => [id, thread])));
}

/** agents without those another thread lists: what a thread holding these sessions may count and draw as its own. */
export function threadAgents(sessions: Agent[], agents: Agent[], homes?: Map<string, Thread>): Agent[] {
  const listed = new Set(sessions.map(agent => agent.id));
  return agents.filter(agent => listed.has(agent.id) || !homes?.has(agent.id));
}

/** Live sessions no thread lists, so a store without threads still shows every session. */
export function unthreaded(agents: Agent[] = [], threads: Thread[] = []): Agent[] {
  const listed = new Set(threads.flatMap(thread => thread.sessions || []));
  return agents.filter(agent => !agent.gone && !listed.has(agent.id));
}

/** The session a thread opens: its lead when it still has a card, else its first listed session. */
export function threadSession(thread: Thread, agents: Agent[] = []): string {
  const known = new Set(agents.map(agent => agent.id));
  if (thread.leadSession && known.has(thread.leadSession)) return thread.leadSession;
  return (thread.sessions || []).find(id => known.has(id)) || thread.leadSession || thread.sessions?.[0] || "";
}

/** Compact elapsed time: 45s, 12m, 3h, 2d. */
export function elapsed(ms: number): string {
  return ageOf(0, ms);
}

/**
 * How long a working thread has worked: from its earliest turn start. A harness that reports no prompt has none, so its
 * oldest open tool call stands in, else its newest activity. Empty when no session works.
 */
export function workingTime(row: ThreadRow, now: number): string {
  const working = row.agents.filter(agent => isWorking(agent, now));
  if (!working.length) return "";
  const earliest = (key: "turnStartAt" | "openCallAt") => Math.min(...working.map(agent => Number(agent[key]) || Infinity));
  const turn = earliest("turnStartAt");
  const call = earliest("openCallAt");
  const from = turn < Infinity ? turn : call < Infinity ? call : Math.max(...working.map(agent => Number(agent.lastActivityAt) || 0));
  return from ? elapsed(now - from) : "";
}

/** The session's name for its own chat; a made-up "folder: first prompt words" is no name, so the caller shows the address. */
export function chatName(agent: Agent | undefined, threadTitle = ""): string {
  return agent?.generatedName && !agent.identityName && !agent.runName && agent.name?.includes(": ") ? "" : shortName(agent, threadTitle);
}

/** A few words for a session: the name of its run in a comparison, else its set_identity name, else its harness title or first prompt, else the thread's title. */
export function shortName(agent: Agent | undefined, threadTitle = ""): string {
  if (agent?.runName) return agent.runName;
  const text = (agent?.identityName || agent?.name || threadTitle || "").trim();
  const words = text.split(/\s+/).filter(Boolean);
  const cut = words.slice(0, NAME_WORDS).join(" ");
  const name = cut.length > NAME_CHARS ? cut.slice(0, NAME_CHARS - 1).trimEnd() + "…" : cut;
  return words.length > NAME_WORDS && !name.endsWith("…") ? name + "…" : name;
}

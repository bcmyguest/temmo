// Pure session-state helpers shared by the UI server (ui.ts), the Home and Sessions views, and their tests.
import { runState } from "./activity-rows.js";
import { isCrashed, waitingItems } from "./attention.js";

export const RECENT_MS = 60_000;
export const WORKING_MS = 15 * 60_000;
// An offline session silent this long is dead: the list keeps it folded behind a tap.
export const DEAD_MS = 24 * 60 * 60_000;
// Every session state in list order. Each screen takes its name, chip and dot from these maps (docs/phone-ui.md "Session states").
export const STATES = ["waiting", "failed", "afk", "working", "idle", "offline"];
export const STATE_LABELS = { waiting: "Waiting on you", failed: "Failed", afk: "AFK hold", working: "Working", idle: "Idle", offline: "Offline" };
export const STATE_CHIP = {
  waiting: "border-primary bg-primary/10 text-primary",
  failed: "border-destructive/45 bg-transparent text-destructive",
  afk: "border-border bg-secondary text-secondary-foreground",
  working: "border-live/45 bg-live/10 text-foreground dark:text-live",
  idle: "border-border bg-muted text-muted-foreground",
  offline: "border-dashed border-border bg-transparent text-muted-foreground",
};
export const STATE_DOT = {
  waiting: "bg-primary",
  failed: "border-2 border-foreground",
  afk: "bg-foreground",
  working: "bg-live",
  idle: "border border-muted-foreground",
  offline: "bg-muted-foreground/40",
};
export const STATE_TEXT = {
  waiting: "font-medium text-primary",
  failed: "text-destructive",
  afk: "text-foreground",
  working: "text-foreground dark:text-live",
  idle: "text-muted-foreground",
  offline: "text-muted-foreground",
};
// The states a project row names after its running and idle counts.
const QUIET = ["afk", "failed", "offline"];
const FIRST_WORDS = 6;
// Levels of spawned sessions a thread counts below its own.
const THREAD_DEPTH = 3;

/** The card's online dot. A stopped OpenCode session is offline while the shared server process stays up. */
export function shownOnline(s) {
  if (!s?.online) return false;
  if (s.harness === "opencode" && /^(stop|sessionend|ended)$/i.test(s.event || "")) return false;
  return true;
}

/** True when a pending item holds the agent until the operator answers: blocking and not expired. */
export function waitingOn(pending, now) {
  return (pending || []).some(p => p.blocking && !(p.expiresAt && p.expiresAt < now));
}

/** True when the operator owes this session an answer: an item of the waiting list is its own, or it asked or owns a task question. */
function waitsOnOperator(s, now) {
  return s.taskQuestion === true || waitingItems([s], now).length > 0;
}

/** True while a turn runs: the runner says so, a job runs, a tool call opened under 15 min ago, a row came in the last 60 s, or a subagent runs. */
function inTurn(s, now) {
  return s.runningJobs > 0 || (shownOnline(s) && s.runnerStatus === "running")
    || Boolean(s.openCallAt && now - s.openCallAt < WORKING_MS)
    || Boolean(s.lastActivityAt && now - s.lastActivityAt < RECENT_MS)
    || Boolean(s.subagents?.some(run => runState(run, now) === "running"));
}

/**
 * State of one session from server facts; the first match wins:
 * failed (offline with the runner's reason), waiting (the operator owes it an answer), afk (its Stop hook holds the turn
 * in AFK mode), working (a turn runs), idle (online), else offline. A running job outranks a hold.
 */
export function sessionState(s, now) {
  if (isCrashed(s)) return "failed";
  if (waitsOnOperator(s, now)) return "waiting";
  if (shownOnline(s) && s.afkHold && !(s.runningJobs > 0)) return "afk";
  if (inTurn(s, now)) return "working";
  return shownOnline(s) ? "idle" : "offline";
}

/** True when a session waiting on the operator goes on working: nothing it asked holds its turn. */
export function stillWorking(s, now) {
  return sessionState(s, now) === "waiting" && s.waiting !== true && !s.login && !waitingOn(s.pending, now) && inTurn(s, now);
}

/** True when the session has a live turn, whether or not the operator also owes it an answer: what every "N working" counts. */
export function isWorking(s, now) {
  return sessionState(s, now) === "working" || stillWorking(s, now);
}

const LIVE = new Set(["waiting", "afk", "working"]);

/** True when the chat would show this session as waiting, held, or working, not idle or offline. */
export function isLive(s, now) {
  return LIVE.has(sessionState(s, now));
}

/** Each listed agent's sessionState by address, for the task board; gone agents are left out. */
export function ownerStatesOf(agents = [], now) {
  return Object.fromEntries(agents.filter(item => !item.gone).map(item => [item.id, sessionState(item, now)]));
}

/** True for the states that count as working now. */
export function isLiveState(state) {
  return LIVE.has(state);
}

/** True when All sessions keeps this group open. Idle and offline stay in the collapsed inactive section. */
export function isOpenGroup(group) {
  return LIVE.has(group);
}

/**
 * Open-list cards by group, and the idle and older failed roots that fold into the inactive section. A failure stays open
 * for a day. Offline stays out of all three.
 */
export function listedGroups(tree, now = Date.now()) {
  const open = new Map(STATES.filter(group => isOpenGroup(group) || group === "failed").map(group => [group, []]));
  const idle = [], failed = [];
  for (const node of tree) {
    if (isOpenGroup(node.group)) open.get(node.group).push(node);
    else if (node.group === "failed") (now - lastSeenAt(node) < DEAD_MS ? open.get("failed") : failed).push(node);
    else if (node.group === "idle") idle.push(node);
  }
  return { open, idle, failed };
}

/** A project's sessions for its sidebar row: running counts live turns, inactive the online sessions without one. */
export function sessionCounts(agents, now = Date.now()) {
  return { running: agents.filter(agent => isWorking(agent, now)).length, inactive: agents.filter(agent => sessionState(agent, now) === "idle").length };
}

/** The project's sessions sessionCounts leaves out, by state, so its row adds up; a session waiting on the operator shows in the waiting count. */
export function quietCounts(agents, now = Date.now()) {
  const states = agents.map(agent => sessionState(agent, now));
  return Object.fromEntries(QUIET.map(state => [state, states.filter(item => item === state).length]).filter(([, count]) => count > 0));
}

/**
 * How many agents are working under these sessions and the children they spawned: each with a live turn, by the rule
 * sessionCounts uses, plus each running subagent run. An idle process and a run gone quiet count for nothing.
 */
export function workingCount(sessions, all, now) {
  const seen = new Set();
  const visit = (agent, depth) => {
    if (seen.has(agent.id) || depth > THREAD_DEPTH) return 0;
    seen.add(agent.id);
    const kids = all.filter(kid => kid.parent === agent.id && kid.id !== agent.id);
    // A child run is a session of its own, counted when its parent's children are visited.
    const runs = (agent.subagents || []).filter(run => !run.child && runState(run, now) === "running");
    return (!agent.gone && isWorking(agent, now) ? 1 : 0) + runs.length + kids.reduce((sum, kid) => sum + visit(kid, depth + 1), 0);
  };
  return sessions.reduce((sum, agent) => sum + visit(agent, 0), 0);
}

/** The wake to show for a session, or null once it reported after the wake began or the wake is no longer running. */
export function visibleWake(wake, agent) {
  if (!wake?.status) return null;
  const reported = Math.max(agent?.seenAt || 0, agent?.statusAt || 0);
  if (wake.at && reported > wake.at) return null;
  // A wake whose session is back online needs no banner, waking or finished; a failed one keeps its Retry.
  if (agent?.online && wake.status !== "failed") return null;
  return wake;
}

/** "<folder>: first words of the first prompt", the folder alone, or "". */
export function fallbackName(folder, prompt) {
  const words = typeof prompt === "string" ? prompt.replace(/\s+/g, " ").trim().split(" ").slice(0, FIRST_WORDS).join(" ") : "";
  return [folder, words].filter(Boolean).join(": ").slice(0, 80);
}

/** When the card, or any session nested under it, was last active (ms). */
export function lastSeenAt(node) {
  return Math.max(node.seenAt || 0, node.lastActivityAt || 0, ...(node.children || []).map(lastSeenAt));
}

/** A card offline for a day is dead: still listed, but behind one tap so live work stays on screen. */
export function isDead(node, now) {
  return (node.group || node.state) === "offline" && now - lastSeenAt(node) >= DEAD_MS;
}

/** Cards ordered by state, then newest activity; children whose parent is listed nest under it and lift its group. */
export function sessionTree(sessions, now, { separateOffline = false } = {}) {
  const byId = new Map(sessions.map(s => [s.id, { ...s, state: sessionState(s, now), children: [] }]));
  const roots = [];
  for (const node of byId.values()) {
    const parent = node.parent && node.parent !== node.id ? byId.get(node.parent) : null;
    if (parent && (!separateOffline || section(node) === section(parent)) && !isAncestor(byId, node.id, parent.id)) parent.children.push(node);
    else roots.push(node);
  }
  const rank = node => Math.min(STATES.indexOf(node.state), ...node.children.map(rank));
  const recent = node => Math.max(node.seenAt || 0, node.lastActivityAt || 0, ...node.children.map(recent));
  const order = list => list.sort((a, b) => rank(a) - rank(b) || recent(b) - recent(a) || a.id.localeCompare(b.id)).forEach(n => order(n.children));
  order(roots);
  for (const node of roots) node.group = STATES[rank(node)];
  return roots;
}

// Which separate part of the list a card belongs to: failed, offline, or the rest.
const section = node => node.state === "failed" || node.state === "offline" ? node.state : "";

// True when id is parentId or one of its ancestors, which would make a cycle.
function isAncestor(byId, id, parentId) {
  for (let at = parentId, seen = 0; at && seen < 50; seen++) {
    if (at === id) return true;
    at = byId.get(at)?.parent;
  }
  return false;
}

/**
 * Whether the Stop button shows: a turn the runner holds is running, or a working session can take an interrupt
 * (any runner-held harness; outside the runner only Codex and OpenCode, lib/sessions/control.ts interruptSession).
 */
export function canStop(s, now) {
  if (s.runnerStatus === "running") return true;
  if (!isWorking(s, now)) return false;
  const peer = String(s.id || "").split("#")[0];
  return Boolean(s.runnerStatus) || (shownOnline(s) && ["codex", "opencode"].includes(peer));
}

/** True while a healthy turn runs: a move waits for it, but cuts one the runner marked offline. */
export const moveBlocked = s => s.runnerStatus === "running" && !s.offlineReason;

/** The threads you started whose turn the runner marked offline; an agent's child or a team role is its parent's to recover. */
export const stalledTurns = agents => (agents || []).filter(item => item.offlineReason && !item.online && item.runnerStatus === "running" && item.moveFrom);

/**
 * Whether the menu offers "Stop turn": wherever the Stop button shows, and on any online Codex or OpenCode session, which
 * may still hold a turn while it waits on an approval, runs one long tool call, or says nothing. The server takes the stop there.
 */
export function canInterrupt(s, now) {
  return canStop(s, now) || (shownOnline(s) && ["codex", "opencode"].includes(String(s.id || "").split("#")[0]));
}

// The factory's cap on open pull requests: the tick saves which team/* PRs wait, and a claim by a factory session reads it.
// At the cap a factory session starts no new task; a task with an open PR, or one already in work, goes on.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { liveSessions } from "./factory-board.ts";
import { prTask, runOfBranch } from "./merge-sweep.ts";
import { runIds, runStatus } from "./pattern-runs.ts";
import { writeFileAtomic } from "./store.ts";
import { TaskClaimedError, wholeNotes } from "./tasks.ts";
import type { Cfg } from "./messaging.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- gh JSON, run files and task records
type Json = any;
type OpenPr = { number: number; branch: string };
type WaitingPr = OpenPr & { tasks: string[] };
/**
 * The last read PR list: the team PRs that count (`waiting`), every open PR, and `claimable`, the tasks matched to one. `paused` says the
 * merge policy is not live. `told` is the hold each PM (by run and address) and the operator last heard, "" for none. `liftedAt` is when the last hold ended.
 */
type PrCap = { at: number; cap: number; paused: boolean; waiting: WaitingPr[]; open: OpenPr[]; claimable: string[]; told: Record<string, string>; liftedAt?: number };

export const MAX_OPEN_PRS = 5;
// A list older than this holds nothing, so an unreadable PR list or a stopped tick never blocks claims for long.
export const PR_CAP_FRESH_MS = 60 * 60_000;
const CHILD_RUN = /^run:(.+)$/;

export const prCapFile = (cfg: { stateDir: string; project: string }) => join(cfg.stateDir, cfg.project, "factory-pr-cap.json");

function readPrCap(cfg: { stateDir: string; project: string }): PrCap | undefined {
  try {
    const saved = JSON.parse(readFileSync(prCapFile(cfg), "utf8"));
    const usable = Array.isArray(saved?.waiting) && saved.waiting.every((pr: Json) => Array.isArray(pr?.tasks)) && Array.isArray(saved.claimable);
    // A file saved before `open` existed names no other PR.
    const open = [saved?.open ?? []].flat().filter((pr: Json) => Number.isInteger(pr?.number) && pr.branch);
    return usable ? { ...saved, open, told: { ...saved.told } } : undefined;
  } catch { return undefined; }
}

const listed = (waiting: WaitingPr[]) => waiting.map((pr) => `#${pr.number} (${pr.tasks.join(", ") || pr.branch})`).join(", ");

/** The saved list while it is fresh and at the cap, else undefined. */
export function prCapHeld(cfg: { stateDir: string; project: string }, now = Date.now()): PrCap | undefined {
  const saved = readPrCap(cfg);
  return saved && now - saved.at < PR_CAP_FRESH_MS && saved.waiting.length >= saved.cap ? saved : undefined;
}

/** When the last hold ended: `now` while one holds, PR_CAP_FRESH_MS after the last read for one that went stale, undefined when none is known. */
export function prCapEnd(cfg: { stateDir: string; project: string }, now = Date.now()): number | undefined {
  const saved = readPrCap(cfg);
  if (!saved || saved.waiting.length < saved.cap) return saved?.liftedAt;
  return Math.min(now, saved.at + PR_CAP_FRESH_MS);
}

/** Whether the session is a PM or lane of a factory run with no task to build. An unreadable task store counts as none. */
function idlesInFactory(run: Json, address: string, tasks: () => Json[]): boolean {
  if (run?.definition?.name !== "factory") return false;
  if (!["pm", "lane"].some((role) => (run.instances?.[role] ?? []).includes(address) || run.sessions?.[role] === address)) return false;
  try { return !tasks().some((task) => task.status === "building" && task.owner === address); } catch { return true; }
}

/** Whether ending a turn without a handoff is what the hold asks of this session: of an idle lane always, of a PM once it was told, since only a PM told of the hold hears that it ended. */
export function waitsAtPrCap(cfg: { stateDir: string; project: string }, run: Json, address: string, tasks: () => Json[], now = Date.now()): boolean {
  const held = prCapHeld(cfg, now);
  if (!held || !idlesInFactory(run, address, tasks)) return false;
  return (run.instances?.lane ?? []).includes(address) || Boolean(held.told[`${run.id} ${address}`]);
}

/** The reaper's `waitedUntil` (lib/pattern-stall.ts): an idle factory PM or lane waited until the hold ended. */
export const prCapWait = (cfg: { stateDir: string; project: string }, tasks: () => Json[], now = Date.now()) => (run: Json, address: string): number | undefined =>
  idlesInFactory(run, address, tasks) ? prCapEnd(cfg, now) : undefined;

/** Whether a task, or a patch to one, names the PR by number, link or head branch in its title, detail or notes. A mention may let an extra task through; the task that finishes the PR is never refused. */
function namesPr(task: Json, pr: OpenPr): boolean {
  const number = new RegExp(`(?:#|/pull/|\\b(?:PRs?|pull requests?)[\\s-]*)${pr.number}(?!\\d)`, "i");
  const notes = wholeNotes<Json>([task?.progress ?? []].flat()).map((note) => note.text);
  return [task?.title, task?.detail, ...notes].some((text) => number.test(String(text)) || String(text).includes(pr.branch));
}

/** Whether a lane may claim the task under this hold: always without one, else only a task the tick matched to an open PR, or one that names one now or in the claim's patch. */
export const claimableUnder = (held: PrCap | undefined, task: Json, patch?: Json): boolean =>
  !held || held.claimable.includes(task?.id) || held.open.some((pr) => namesPr(task, pr) || namesPr(patch, pr));

/** Whether the task's owner is who last built it, so that owner may resume it at the cap (`started`, lib/tasks.ts). */
export const resumable = (task: Json): boolean => Boolean(task?.owner) && task.started === task.owner;

/** Every task that names the PR, plus prTask's pick. */
function tasksOf(pr: Json, tasks: Json[], runOf: (id: string) => Json | undefined): string[] {
  const branch = String(pr.headRefName);
  const id = runOfBranch(branch);
  const built = prTask(tasks, pr, id ? runOf(id) : undefined, "merge-sweep", runOf);
  return tasks.filter((task) => task === built || namesPr(task, { number: pr.number, branch })).map((task) => String(task.id));
}

/** Saves the open PRs; `paused` undefined (policy unreadable) keeps the last known. True when the cap held before and does not now. */
export function savePrCap(cfg: Cfg, { prs, tasks, cap, paused, runOf, now = Date.now() }: { prs: Json[]; tasks: Json[]; cap: number; paused?: boolean; runOf: (id: string) => Json | undefined; now?: number }): boolean {
  const before = readPrCap(cfg);
  const open = prs.filter((pr) => pr.state === "OPEN").sort((a, b) => a.number - b.number)
    .map((pr) => ({ number: pr.number, branch: String(pr.headRefName), tasks: tasksOf(pr, tasks, runOf) }));
  // Anyone can open a PR from a fork and name its branch team/*; only this repo's branches are the factory's.
  const forks = new Set(prs.filter((pr) => pr.isCrossRepository).map((pr) => pr.number));
  const waiting = open.filter((pr) => pr.branch.startsWith("team/") && !forks.has(pr.number));
  const claimable = [...new Set(open.flatMap((pr) => pr.tasks))];
  const lifted = Boolean(before && before.waiting.length >= before.cap && waiting.length < cap);
  const liftedAt = lifted ? now : before?.liftedAt;
  writeFileAtomic(prCapFile(cfg), `${JSON.stringify({ at: now, cap, paused: paused ?? before?.paused ?? false, waiting, open: open.map(({ number, branch }) => ({ number, branch })), claimable, told: before?.told ?? {}, ...(liftedAt ? { liftedAt } : {}) })}\n`);
  return lifted;
}

/**
 * Tells each factory PM once per change that the cap holds and which PRs wait, and once that it lifted. While merging is
 * paused only the operator can lower the count, so `alert` tells them once per change too. Returns log lines.
 */
export async function tellPrCap(cfg: Cfg, { pms, notify, alert, wake }: { pms: { run: Json; pm: string }[]; notify: (address: string, text: string) => Promise<void>; alert?: (text: string) => Promise<void>; wake: boolean }): Promise<string[]> {
  const saved = readPrCap(cfg);
  if (!saved) return [];
  const { cap, waiting, paused } = saved;
  const holds = waiting.length >= cap;
  const state = holds ? `${paused ? "paused " : ""}${cap}: ${waiting.map((pr) => pr.number).join(",")}` : "";
  const count = `${waiting.length} team PRs wait (cap ${cap})`;
  const remedy = paused
    ? "Merging is paused (the merge policy is not live), so the factory merges and closes nothing: only the operator can lower the count, by merging or closing PRs or setting the policy to live."
    : 'Get these PRs merged or closed first: assign fixes, or record "close PR #N: <why>" on the task.';
  const held = `The factory's open PR cap holds: ${count}: ${listed(waiting)}. Lanes cannot claim a new task until the count drops below ${cap}; a task with an open PR stays claimable. ${remedy} Until the tick says the cap lifted, send backlog ready only for a task with an open PR or one the tick names, and start no blitz, cleanup, docs, ux or scout round, since each opens a PR.`;
  const lifted = `The factory's open PR cap lifted: ${count}. Lanes may claim new tasks again; send backlog ready.`;
  // Kept through a tick with no live factory run, so an unchanged list alerts the operator once.
  const told: Record<string, string> = holds && paused ? { operator: saved.told.operator ?? "" } : {};
  const out: string[] = [];
  const tell = async (key: string, who: string, next: string, send: () => Promise<void>) => {
    told[key] = saved.told[key] ?? "";
    if (told[key] === next) return;
    try {
      await send();
      told[key] = next;
      out.push(`told ${who} the open PR cap ${next ? `holds: ${listed(waiting)}` : "lifted"}`);
    } catch (error) { out.push(`could not tell ${who} about the open PR cap: ${(error as Error).message}`); }
  };
  for (const { run, pm } of pms) {
    const key = `${run.id} ${pm}`;
    if (holds || wake) await tell(key, `${pm} (run ${run.id})`, state, () => notify(pm, holds ? held : lifted));
    else told[key] = saved.told[key] ?? "";
  }
  if (alert && pms.length && holds && paused) await tell("operator", "the operator", state, () => alert(`The factory starts no new work: ${count}: ${listed(waiting)}. Merging is paused, so only you can lower the count: merge or close some, or set the merge policy to live.`));
  writeFileAtomic(prCapFile(cfg), `${JSON.stringify({ ...saved, told })}\n`);
  return out;
}

const live = (run: Json) => run?.status === "running" || run?.status === "suspended";

/** Whether the caller works in a live factory run, and whether it may resume the owner's task: as the owner, or in the feature run paired with that lane. */
function factoryCaller(cfg: Cfg, caller: string, owner: unknown) {
  // An unreadable run file names no factory session, so it never refuses a caller outside the factory.
  const read = (id: string): Json => { try { return runStatus(cfg, id); } catch { return undefined; } };
  const found = { inside: false, child: false, resumes: caller === owner };
  for (const run of runIds(cfg).map(read)) {
    if (!live(run) || run.definition?.name !== "factory") continue;
    if (liveSessions([run]).has(caller)) found.inside = true;
    for (const [index, address] of [run.instances?.feature ?? []].flat().entries()) {
      const child = CHILD_RUN.exec(String(address))?.[1];
      if (!child || !liveSessions([read(child)]).has(caller)) continue;
      found.inside = found.child = true;
      if (owner && run.instances?.lane?.[index] === owner) found.resumes = true;
    }
  }
  return found;
}

/** Refuses a factory session's patch that moves a new task to building while the cap holds; every other caller and change passes. */
export function assertPrCap(cfg: Cfg, task: Json, id: string, patch: Json, now = Date.now()): void {
  if (!cfg.session || !cfg.stateDir || (task?.owner && task.status === "building")) return;
  const held = prCapHeld(cfg, now);
  if (!held || claimableUnder(held, task, patch)) return;
  const { inside, child, resumes } = factoryCaller(cfg, `${cfg.peer}#${cfg.session}`, task?.owner);
  if (!inside || (resumes && resumable(task))) return;
  // A feature run has no tick to wake it, so its engineer hands back instead of waiting.
  const wait = child ? 'send "idle", or your role\'s event for blocked work, with the cap in the note' : "end your turn without a handoff; the factory tick wakes you when claiming resumes";
  throw new TaskClaimedError(`task ${id} waits: ${held.waiting.length} factory PRs are open (cap ${held.cap}): ${listed(held.waiting)}. Every task without an open PR is refused until one merges or closes. Claim a decided task with an open PR (${held.claimable.join(", ") || "none now"}), else ${wait}.`);
}

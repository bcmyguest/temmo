// The factory's cap on open pull requests: the tick saves which team/* PRs wait, and a claim by a factory session reads it.
// At the cap a factory session starts no new task; a task with an open PR, or one already in work, goes on.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { linkedPrs, liveSessions } from "./factory-board.ts";
import { prTask, runOfBranch } from "./merge-sweep.ts";
import { listRuns, runStatus } from "./pattern-runs.ts";
import { writeFileAtomic } from "./store.ts";
import { CLAIM_HELD, TaskClaimedError } from "./tasks.ts";
import type { Cfg } from "./messaging.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- gh JSON, run files and task records
type Json = any;
type WaitingPr = { number: number; branch: string; tasks: string[] };
/** The last read PR list; `told` is the hold each factory run's PM last heard, "" for none. */
type PrCap = { at: number; cap: number; waiting: WaitingPr[]; told: Record<string, string> };

export const MAX_OPEN_PRS = 5;
// A list older than this holds nothing, so an unreadable PR list or a stopped tick never blocks claims for long.
export const PR_CAP_FRESH_MS = 60 * 60_000;
const CHILD_RUN = /^run:(.+)$/;

export const prCapFile = (cfg: { stateDir: string; project: string }) => join(cfg.stateDir, cfg.project, "factory-pr-cap.json");

function readPrCap(cfg: { stateDir: string; project: string }): PrCap | undefined {
  try { return JSON.parse(readFileSync(prCapFile(cfg), "utf8")); } catch { return undefined; }
}

const listed = (waiting: WaitingPr[]) => waiting.map((pr) => `#${pr.number} (${pr.tasks.join(", ") || pr.branch})`).join(", ");

/** The saved list while it is fresh and at the cap, else undefined. */
export function prCapHeld(cfg: { stateDir: string; project: string }, now = Date.now()): PrCap | undefined {
  const saved = readPrCap(cfg);
  return saved && now - saved.at < PR_CAP_FRESH_MS && saved.waiting.length >= saved.cap ? saved : undefined;
}

/** Whether a lane may claim the task under this hold: always without one, else only a task with an open PR. */
export const claimableUnder = (held: PrCap | undefined, id: string): boolean => !held || held.waiting.some((pr) => pr.tasks.includes(id));

/** Saves the open team/* PRs with the tasks each belongs to. True when the cap held before and does not now. */
export function savePrCap(cfg: Cfg, { prs, tasks, cap, runOf, now = Date.now() }: { prs: Json[]; tasks: Json[]; cap: number; runOf: (id: string) => Json | undefined; now?: number }): boolean {
  const before = readPrCap(cfg);
  const open = prs.filter((pr) => pr.state === "OPEN" && String(pr.headRefName).startsWith("team/")).sort((a, b) => a.number - b.number);
  const links = tasks.map((task) => ({ id: task.id, linked: linkedPrs(task, open) }));
  const waiting = open.map((pr) => {
    const run = runOfBranch(String(pr.headRefName));
    const built = prTask(tasks, pr, run ? runOf(run) : undefined, "merge-sweep", runOf);
    const ids = links.filter((task) => task.linked.includes(pr)).map((task) => task.id);
    return { number: pr.number, branch: String(pr.headRefName), tasks: [...new Set([...ids, ...(built ? [built.id] : [])])] };
  });
  writeFileAtomic(prCapFile(cfg), `${JSON.stringify({ at: now, cap, waiting, told: before?.told ?? {} })}\n`);
  return Boolean(before && before.waiting.length >= before.cap && waiting.length < cap);
}

/** Tells each factory PM once per change that the cap holds and which PRs wait, and once that it lifted. Returns log lines. */
export async function tellPrCap(cfg: Cfg, pms: { run: Json; pm: string }[], notify: (address: string, text: string) => Promise<void>, wake: boolean): Promise<string[]> {
  const saved = readPrCap(cfg);
  if (!saved) return [];
  const { cap, waiting } = saved;
  const state = waiting.length >= cap ? `${cap}: ${waiting.map((pr) => pr.number).join(",")}` : "";
  const held = `The factory's open PR cap holds: ${waiting.length} team PRs wait (cap ${cap}): ${listed(waiting)}. Lanes cannot claim a new task until the count drops below ${cap}; a task with an open PR stays claimable. Get these PRs merged or closed first: assign fixes, or record "close PR #N: <why>" on the task. Until the tick says the cap lifted, send backlog ready only for a task with an open PR, and start no blitz, cleanup, docs, ux or scout round, since each opens a PR.`;
  const lifted = `The factory's open PR cap lifted: ${waiting.length} team PRs wait (cap ${cap}). Lanes may claim new tasks again; send backlog ready.`;
  const told: Record<string, string> = {};
  const out: string[] = [];
  for (const { run, pm } of pms) {
    const last = saved.told[run.id] ?? "";
    told[run.id] = last;
    if (last === state || (!state && !wake)) continue;
    try {
      await notify(pm, state ? held : lifted);
      told[run.id] = state;
      out.push(`told ${pm} (run ${run.id}) the open PR cap ${state ? `holds: ${listed(waiting)}` : "lifted"}`);
    } catch (error) { out.push(`could not tell ${pm} (run ${run.id}) about the open PR cap: ${(error as Error).message}`); }
  }
  writeFileAtomic(prCapFile(cfg), `${JSON.stringify({ ...saved, told })}\n`);
  return out;
}

/** The sessions of live factory runs and of the feature runs their lanes call. */
function factorySessions(cfg: Cfg): Set<string> {
  const runs = listRuns(cfg).filter((run: Json) => run.definition?.name === "factory" && (run.status === "running" || run.status === "suspended"));
  const features = runs.flatMap((run: Json) => run.instances?.feature ?? []).flatMap((address: unknown) => CHILD_RUN.exec(String(address))?.[1] ?? []);
  return liveSessions([...runs, ...features.flatMap((id: string) => { try { return [runStatus(cfg, id)]; } catch { return []; } })]);
}

/** Refuses a factory session's move of a new task to building while the cap holds; every other caller and change passes. */
export function assertPrCap(cfg: Cfg, task: Json, id: string, now = Date.now()): void {
  if (!cfg.session || !cfg.stateDir) return;
  const caller = `${cfg.peer}#${cfg.session}`;
  // Work already under way finishes, a blocked task its own lane resumes included.
  if (task && (CLAIM_HELD.includes(task.status) || (task.status === "blocked" && task.owner === caller))) return;
  const held = prCapHeld(cfg, now);
  if (claimableUnder(held, id) || !held || !factorySessions(cfg).has(caller)) return;
  throw new TaskClaimedError(`task ${id} waits: ${held.waiting.length} factory PRs are open (cap ${held.cap}): ${listed(held.waiting)}. Every task without an open PR is refused until one merges or closes. Claim a decided task named here, else end your turn without a handoff; the factory tick wakes you when claiming resumes.`);
}

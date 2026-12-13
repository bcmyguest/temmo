// One scheduled factory tick: the merge sweep, then a new factory run while fewer than concurrency.factoryRuns are
// unsettled (default 1). Runs share one backlog; a lane's claim (lib/tasks.ts claimTask) keeps two runs off one task.
// Off until the project's factory switch (lib/factory-switch.ts) or defaults.json "factory" turns it on.
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { concurrencyLimits } from "./concurrency.ts";
import { checkStalls, STALL_MINUTES } from "./factory-stall.ts";
import { factoryOn } from "./factory-switch.ts";
import { repoDir } from "./names.ts";
import { mergeSweep } from "./merge-sweep.ts";
import { sendMessage } from "./messaging.ts";
import { findRoleSession, listRuns, rebriefRole, runnerDelivery, runStatus } from "./pattern-runs.ts";
import { patternTick } from "./pattern-tick.ts";
import { JOURNAL_PREFIX } from "./schedule-session.ts";
import { listOwned } from "./sessions/registry.ts";
import { openTasks } from "./tasks.ts";
import type { LandRun } from "./land.ts";
import type { Cfg } from "./messaging.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- runner replies are JSON
type Json = any;

export const FACTORY_TASK = "Run the factory: groom the backlog from the CEO direction, build ready tasks in three lanes, blitz every 5 merges.";

/** The repo-relative factory.json: under .temmo, or the old .ai-collab while setup has not moved it. */
export function factoryConfig(root: string): string {
  return `${basename(repoDir(root))}/factory/factory.json`;
}
export const DEFAULT_MISSION = "MISSION.md";

/** The repo's mission file, repo-relative: factory.json "mission", else MISSION.md. Throws on a path that leaves the repo. */
export function missionPath(root: string): string {
  const config = factoryConfig(root);
  const file = join(root, config);
  const mission = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).mission ?? DEFAULT_MISSION : DEFAULT_MISSION;
  if (typeof mission !== "string" || !mission || mission.startsWith("/") || mission.split("/").includes("..")) throw new Error(`${config} mission must be a repo-relative path`);
  return mission;
}

/** factory.json "stallMinutes", else STALL_MINUTES. Throws on a value that is not a positive number. */
export function stallMinutes(root: string): number {
  const file = join(root, factoryConfig(root));
  const value = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).stallMinutes ?? STALL_MINUTES : STALL_MINUTES;
  if (typeof value !== "number" || !(value > 0)) throw new Error(`${factoryConfig(root)} stallMinutes must be a positive number`);
  return value;
}

/** A pattern run file, or undefined when it is missing or unreadable, so its PR has no trusted reviewer. */
function readRun(cfg: Cfg, id: string): Json | undefined {
  try { return runStatus(cfg, id); } catch { return undefined; }
}

/** Statuses whose owner is a team run's session; once that run settles nobody works the task. */
const ORPHANABLE = ["building", "blocked"];

/**
 * Puts each building or blocked task whose run is done or failed back as decided, so the next factory lane can claim it;
 * the note names the old run so the lane picks up its PR branch. Returns one log line per task released.
 */
export async function releaseOrphans(cfg: Cfg, tasks: Json, by = "factory-tick"): Promise<string[]> {
  const out: string[] = [];
  for (const task of tasks.list()) {
    if (!ORPHANABLE.includes(task.status) || typeof task.run !== "string" || !task.run) continue;
    const run = readRun(cfg, task.run);
    if (run?.status !== "done" && run?.status !== "failed") continue;
    const text = `released: run ${task.run} is ${run.status} while this task was ${task.status} under ${task.owner ?? "no owner"}; claim it and continue from that run's team/${task.run} branch and PR`;
    await tasks.update(task.id, { status: "decided", progress: { by, text } });
    out.push(`released: ${task.id} (run ${task.run} ${run.status}, was ${task.status})`);
  }
  return out;
}

/** The PM session of each running or suspended factory run. */
export function factoryPms(cfg: Cfg): { run: Json; pm: string }[] {
  return listRuns(cfg).flatMap((run: Json) => {
    if (run.definition?.name !== "factory" || (run.status !== "running" && run.status !== "suspended")) return [];
    const pm = run.instances?.pm?.[0] ?? run.sessions?.pm;
    return typeof pm === "string" && pm ? [{ run, pm }] : [];
  });
}

/**
 * Tells the PM of each running factory run which tasks were just released, since a release changes no message the PM
 * waits on and idle lanes would otherwise keep reporting nothing ready. Returns one log line per PM told or not reached.
 */
export async function wakeFactoryPm(cfg: Cfg, ids: string[], notify: (address: string, text: string) => Promise<void>): Promise<string[]> {
  if (!ids.length) return [];
  const out: string[] = [];
  for (const { run, pm } of factoryPms(cfg)) {
    const text = `The factory tick put ${ids.length} task(s) back as decided because their runs ended: ${ids.join(", ")}. Each task's last note names the old team/<run> branch and PR to continue from. Assign them to lanes.`;
    try { await notify(pm, text); out.push(`woke: ${pm} (run ${run.id}) about ${ids.join(", ")}`); } catch (error) { out.push(`could not wake ${pm} (run ${run.id}): ${(error as Error).message}`); }
  }
  return out;
}

/**
 * Re-sends the role brief to a session that holds a role of a running or suspended pattern run, so a session that woke
 * into a lost conversation regains its role; a runner run's brief goes through the runner's session input. Resolves a
 * log line, or "" when the session holds no role.
 */
export async function rebriefSession(cfg: Cfg, address: string, runner: Json, env: NodeJS.ProcessEnv): Promise<string> {
  const found = findRoleSession(listRuns(cfg), address);
  if (!found) return "";
  const result = await rebriefRole(cfg, found.id, found.role, found.index + 1, { env, ...(found.runner ? { deliver: runnerDelivery(runner) } : {}) });
  const failed = result.sessions.find((item) => item.status === "failed");
  if (failed) throw new Error(failed.detail ?? "delivery failed");
  return `rebriefed ${address} as ${found.role} of run ${found.id}`;
}

/** The lines to log. `root` is the host checkout the sweep runs gh and git in. */
export async function factoryTick({ cfg, root, runner, env = process.env, run, tasks = openTasks(cfg.project, env) }: {
  cfg: Cfg; root: string; runner: Json; env?: NodeJS.ProcessEnv; run?: LandRun; tasks?: Json;
}): Promise<string[]> {
  if (!factoryOn(cfg, env)) return ["skipped: factory is off; set \"factory\": true in defaults.json to run it"];
  const mission = missionPath(root);
  if (!existsSync(join(root, mission))) return [`skipped: no mission file ${mission}; write the product vision there or set "mission" in ${factoryConfig(root)}`];
  // Under the operator's address the sweep's notice reads as a system message, never as the operator's words.
  const notify = async (address: string, text: string) => { await sendMessage(cfg, address, text, cfg.peer === "operator" ? { system: true } : {}); };
  const released = await releaseOrphans(cfg, tasks);
  released.push(...await wakeFactoryPm(cfg, released.map((line) => /^released: (\S+)/.exec(line)?.[1] ?? "").filter(Boolean), notify));
  const lines = (await mergeSweep({ cwd: root, tasks, runOf: (id) => readRun(cfg, id), notify, ...(run ? { run } : {}) }))
    .filter((item) => item.action !== "skipped")
    .map((item) => `sweep: #${item.pr} ${item.action}${item.task ? ` (${item.task})` : ""}: ${item.detail}`);
  lines.unshift(...released);
  // Stall lines carry the journal prefix, so the runner logs each action (runner/schedules.ts).
  const stalls = await checkStalls({ cfg, tasks, owned: listOwned(cfg), pms: factoryPms(cfg).map(({ pm }) => pm), notify, rebrief: (address) => rebriefSession(cfg, address, runner, env), thresholdMs: stallMinutes(root) * 60_000 });
  lines.push(...stalls.map((line) => `${JOURNAL_PREFIX}${line}`));
  lines.push(await patternTick({ cfg, pattern: "factory", task: `${FACTORY_TASK} Mission file: ${mission}.`, runner, env, limit: concurrencyLimits(env).factoryRuns }));
  return lines;
}

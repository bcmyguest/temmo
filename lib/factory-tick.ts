// One scheduled factory tick: the merge sweep, then a new factory run while fewer than concurrency.factoryRuns are
// unsettled (default 1). Runs share one backlog; a lane's claim (lib/tasks.ts claimTask) keeps two runs off one task.
// Off until the project's factory switch (lib/factory-switch.ts) or defaults.json "factory" turns it on.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { broadcastTopic } from "./config.ts";
import { getPattern } from "./catalog/patterns.ts";
import { concurrencyLimits, lanesFor } from "./concurrency.ts";
import { autoAnswerTasks, closeObsoletePrs, closeRequestedPrs, closeStaleDrafts, openPrReport, listPrs, liveSessions, reconcilePrTasks, releaseStaleOwners, STALE_DRAFT_DAYS, unblockTasks } from "./factory-board.ts";
import { claimableUnder, MAX_OPEN_PRS, prCapEnd, prCapHeld, resumable, savePrCap, tellPrCap } from "./factory-pr-cap.ts";
import { checkStalls, idleLaneFile, STALL_MINUTES, wakeIdleLanes } from "./factory-stall.ts";
import { factoryOn, factoryState, type FactoryState } from "./factory-switch.ts";
import { ceilingHold } from "./factory-status.ts";
import { repoDir } from "./names.ts";
import { basePolicy, mergeSweep } from "./merge-sweep.ts";
import { currentMode, storedMode } from "./mode.ts";
import { publish, sendMessage } from "./messaging.ts";
import { definitionOf, findRoleSession, listRuns, rebriefRole, refreshDefinition, runnerDelivery, runStatus, TEMPLATE_LINE } from "./pattern-runs.ts";
import { patternTick } from "./pattern-tick.ts";
import { recordAutoQuestions } from "./questions.ts";
import { JOURNAL_PREFIX } from "./schedule-session.ts";
import { listOwned } from "./sessions/registry.ts";
import { readJson } from "./store.ts";
import { openTasks } from "./tasks.ts";
import { execRun, type LandRun } from "./land.ts";
import type { Cfg } from "./messaging.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- runner replies are JSON
type Json = any;

export const FACTORY_TASK = "Run the factory: groom the backlog from the CEO direction, build ready tasks in three lanes, blitz every 5 merges.";

/** The repo-relative factory.json: under .temmo, or the old .ai-collab while setup has not moved it. */
export function factoryConfig(root: string): string {
  return `${basename(repoDir(root))}/factory/factory.json`;
}
export const DEFAULT_MISSION = "MISSION.md";
// The team the merge sweep starts to review a PR whose own run ended.
export const REVIEW_PATTERN = "review";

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

/** factory.json "staleDraftDays", else STALE_DRAFT_DAYS. Throws on a value that is not a positive number. */
export function staleDraftDays(root: string): number {
  const file = join(root, factoryConfig(root));
  const value = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).staleDraftDays ?? STALE_DRAFT_DAYS : STALE_DRAFT_DAYS;
  if (typeof value !== "number" || !(value > 0)) throw new Error(`${factoryConfig(root)} staleDraftDays must be a positive number`);
  return value;
}

/** factory.json "maxOpenPrs", else MAX_OPEN_PRS. Throws on a value that is not a positive whole number. */
export function maxOpenPrs(root: string): number {
  const value = readJson<{ maxOpenPrs?: number }>(join(root, factoryConfig(root)))?.maxOpenPrs ?? MAX_OPEN_PRS;
  if (!Number.isInteger(value) || !(value > 0)) throw new Error(`${factoryConfig(root)} maxOpenPrs must be a positive whole number`);
  return value;
}

/** The runner's sessions that have not ended; undefined when the runner does not answer. */
async function runnerSessions(runner: Json): Promise<Set<string> | undefined> {
  try {
    const reply = await runner.sessions();
    if (reply?.status !== 200 || !Array.isArray(reply.body?.sessions)) return undefined;
    return new Set(reply.body.sessions.filter((item: Json) => item?.status !== "ended").map((item: Json) => String(item.session)));
  } catch {
    return undefined;
  }
}

// Undefined for a task removed while the tick runs.
const taskOf = (tasks: Json, id: string): Json => tasks.list().find((task: Json) => task.id === id);

/**
 * The board reconcile after the sweep (lib/factory-board.ts): PRs settled by hand move their tasks, stale draft team PRs
 * close and release their tasks, PRs of done or superseded work close, blocked tasks whose blockers are done go back
 * to decided, and decided or blocked tasks drop owners that are no live session. Tells each factory PM which
 * tasks became claimable, unless wake is false. Returns the lines to journal.
 */
export async function reconcileBoard({ cfg, root, runner, tasks, run, notify, alert, wake = true, now = Date.now() }: {
  cfg: Cfg; root: string; runner: Json; tasks: Json; run: LandRun; notify: (address: string, text: string) => Promise<void>; alert?: (text: string) => Promise<void>; wake?: boolean; now?: number;
}): Promise<string[]> {
  const by = "factory-tick";
  const out: string[] = [];
  let report = "";
  let prs: Json[] | undefined;
  let mode: string | undefined;
  try {
    prs = await listPrs(root, run);
    out.push(...await reconcilePrTasks(tasks, prs, by));
    mode = await basePolicy(run, root).then((policy) => policy.mode, () => undefined);
    const live = mode === "live";
    out.push(...await closeObsoletePrs({ prs, tasks, cwd: root, live, run }));
    const closedNow = () => new Set(out.map((line) => /^(?:would )?closed? #(\d+)/.exec(line)?.[1]).filter(Boolean).map(Number));
    out.push(...await closeRequestedPrs({ prs, tasks, cwd: root, live, run, skip: closedNow() }));
    const gone = new Set(out.map((line) => /^closed #(\d+)/.exec(line)?.[1]).filter(Boolean).map(Number));
    report = openPrReport(tasks, prs.filter((pr: Json) => !gone.has(pr.number)));
    out.push(...await closeStaleDrafts({ prs, tasks, runOf: (id) => readRun(cfg, id), cwd: root, days: staleDraftDays(root), live, by, now, run }));
  } catch (error) {
    out.push(`PR reconcile skipped: ${(error as Error).message}`);
  }
  // An unreadable PR list keeps the last saved one, which stops holding claims after PR_CAP_FRESH_MS.
  if (prs) {
    try {
      const gone = new Set(out.map((line) => Number(/^closed (?:draft )?#(\d+)/.exec(line)?.[1])));
      const lifted = savePrCap(cfg, { prs: prs.filter((pr) => !gone.has(pr.number)), tasks: tasks.list(), cap: maxOpenPrs(root), ...(mode ? { paused: mode !== "live" } : {}), runOf: (id) => readRun(cfg, id), now });
      // Lanes woken for capped work may be woken again at once for new work.
      if (lifted) rmSync(idleLaneFile(cfg), { force: true });
      out.push(...await tellPrCap(cfg, { pms: factoryPms(cfg), notify, wake, ...(alert ? { alert } : {}) }));
    } catch (error) { out.push(`open PR cap skipped: ${(error as Error).message}`); }
  }
  out.push(...await unblockTasks(tasks, by));
  out.push(...await releaseStaleOwners(tasks, { roles: liveSessions(listRuns(cfg)), sessions: await runnerSessions(runner) }, by));
  const claimable = out.map((line) => /^(?:decided|unowned): (\S+)/.exec(line)?.[1] ?? / released (\S+)$/.exec(line)?.[1]).filter((id): id is string => Boolean(id)).filter((id) => claimableUnder(prCapHeld(cfg, now), taskOf(tasks, id)) || resumable(taskOf(tasks, id)));
  if (wake && claimable.length) {
    for (const { run: factory, pm } of factoryPms(cfg)) {
      const text = `The factory tick made ${claimable.length} decided task(s) claimable (closed or stale PRs, blockers done, owners gone): ${claimable.join(", ")}. Each task's last note says why. Send backlog ready so the lanes claim them.`;
      try { await notify(pm, text); out.push(`woke: ${pm} (run ${factory.id}) about ${claimable.join(", ")}`); } catch (error) { out.push(`could not wake ${pm} (run ${factory.id}): ${(error as Error).message}`); }
    }
  }
  for (const { run: factory, pm } of factoryPms(cfg)) {
    if (!report || reportedPrs.get(factory.id) === report) continue;
    reportedPrs.set(factory.id, report);
    const text = `Open PRs need your call: ${report}. Keep one PR per task, the newest. Close an older PR only once the newest carries every file it lists, or a lane moved that work. Record "PR #N" on the task each PR builds. For a PR whose work is superseded or abandoned, record "close PR #N: <why>" on its task; the next factory tick closes it once; a PR reopened later stays open. Agents never merge.`;
    try { await notify(pm, text); out.push(`told ${pm} (run ${factory.id}) about open PRs`); } catch (error) { out.push(`could not tell ${pm} (run ${factory.id}) about open PRs: ${(error as Error).message}`); }
  }
  return out;
}

// The last open-PR report each factory run's PM got, so an unchanged report is not resent every tick.
const reportedPrs = new Map<string, string>();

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
  // The owner decides, not the run the task names: a lane's claim leaves the old run on the task (lib/tasks.ts claimTask).
  const roles = liveSessions(listRuns(cfg));
  for (const task of tasks.list()) {
    if (!ORPHANABLE.includes(task.status) || typeof task.run !== "string" || !task.run) continue;
    if (typeof task.owner === "string" && roles.has(task.owner)) continue;
    const run = readRun(cfg, task.run);
    if (run?.status !== "done" && run?.status !== "failed") continue;
    const was = task.status;
    const text = `released: run ${task.run} is ${run.status} while this task was ${was} under ${task.owner ?? "no owner"}; claim it and continue from that run's team/${task.run} branch and PR`;
    await tasks.update(task.id, { status: "decided", progress: { by, text } });
    out.push(`released: ${task.id} (run ${task.run} ${run.status}, was ${was})`);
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

/**
 * Gives each running or suspended factory run the factory template as it is now (with project overrides and the lane
 * count), since a run keeps the definition it started with and the factory never ends on its own. A change that keeps
 * every role the run holds is swapped in, and each live instance whose brief changed is rebriefed once; a change that
 * drops or reshapes a held role is refused and the PM is told once per refused template. Returns the lines to journal.
 */
export async function refreshFactoryDefinitions(cfg: Cfg, runner: Json, env: NodeJS.ProcessEnv, notify: (address: string, text: string) => Promise<void>): Promise<string[]> {
  const runs = listRuns(cfg).filter((run: Json) => run.pattern === "factory" && run.definition?.name === "factory" && (run.status === "running" || run.status === "suspended"));
  if (!runs.length) return [];
  let next: Json;
  try { next = definitionOf(lanesFor(getPattern(cfg, "factory", env), env)); } catch (error) { return [`factory template unreadable, runs keep their definition: ${(error as Error).message}`]; }
  const out: string[] = [];
  for (const run of runs) {
    let result;
    try { result = await refreshDefinition(cfg, run.id, next); } catch (error) { out.push(`run ${run.id}: template check failed: ${(error as Error).message}`); continue; }
    if (result.status === "refused") {
      if (!result.fresh) continue;
      const pm = run.instances?.pm?.[0] ?? run.sessions?.pm;
      const text = `The factory template changed, but run ${run.id} keeps its old definition because ${result.conflicts.join("; ")}. Tell the operator; once they agree, send the "stop" event so the next factory tick starts a run on the new template.`;
      let told = "no PM session to tell";
      if (typeof pm === "string" && pm) {
        try { await notify(pm, text); told = `told ${pm}`; } catch (error) { told = `could not tell ${pm}: ${(error as Error).message}`; }
      }
      out.push(`run ${run.id}: kept its definition, the new factory template ${result.conflicts.join("; ")}; ${told}`);
      continue;
    }
    if (result.status !== "swapped") continue;
    out.push(`run ${run.id}: took the current factory template${result.changed.length ? `; changed briefs: ${result.changed.join(", ")}` : ""}`);
    for (const token of result.rebrief) {
      try {
        const sent = await rebriefRole(cfg, run.id, token.role, token.index + 1, { env, line: TEMPLATE_LINE, ...(run.runner ? { deliver: runnerDelivery(runner) } : {}) });
        out.push(...sent.sessions.map((item) => `run ${run.id}: rebriefed ${token.role} ${item.address}: ${item.status}${item.detail ? ` (${item.detail})` : ""}`));
      } catch (error) {
        out.push(`run ${run.id}: could not rebrief ${token.role} #${token.index + 1}: ${(error as Error).message}`);
      }
    }
  }
  return out;
}

/** The line of a tick whose factory does no work now. */
function offLine({ state, problem, opensAt }: FactoryState): string {
  if (state !== "scheduled") return "skipped: factory is off; set \"factory\": true in defaults.json to run it";
  if (problem) return `skipped: factory is scheduled, but ${problem}`;
  return `skipped: factory is scheduled, outside its window${opensAt ? ` until ${new Date(opensAt).toISOString()}` : ""}`;
}

/** Why no factory run may start, read after the sweep: a tick lasts minutes, so its window or state may have ended. */
function startHold(cfg: Cfg, env: NodeJS.ProcessEnv): string {
  const factory = factoryState(cfg, env);
  if (!factory.starts) return factory.state === "draining" ? "skipped: factory is draining" : offLine(factory);
  return ceilingHold(cfg);
}

/** The lines to log. `root` is the host checkout the sweep runs gh and git in. */
export async function factoryTick({ cfg, root, runner, env = process.env, run, tasks = openTasks(cfg.project, env) }: {
  cfg: Cfg; root: string; runner: Json; env?: NodeJS.ProcessEnv; run?: LandRun; tasks?: Json;
}): Promise<string[]> {
  const factory = factoryState(cfg, env);
  if (!factory.ticks) return [offLine(factory)];
  // Draining: work already claimed finishes, and no message invites a lane to claim more.
  const draining = factory.state === "draining";
  const mission = missionPath(root);
  if (!existsSync(join(root, mission))) return [`skipped: no mission file ${mission}; write the product vision there or set "mission" in ${factoryConfig(root)}`];
  // Under the operator's address the sweep's notice reads as a system message, never as the operator's words.
  const notify = async (address: string, text: string) => { await sendMessage(cfg, address, text, cfg.peer === "operator" ? { system: true } : {}); };
  const alert = async (text: string) => { await publish(cfg, broadcastTopic(cfg.project), text, { title: "temmo: factory PR cap" }); };
  // Under AFK auto mode a task question the mode answers (a merge ask too, under auto all) never waits on the operator.
  const answered = await autoAnswerTasks(tasks, await currentMode(cfg).catch(() => storedMode(cfg)), "auto-mode");
  if (answered.length) await recordAutoQuestions(cfg, answered.map((item) => ({ question: `${item.id}: ${item.question}`, ...(item.options ? { options: item.options.map((label) => ({ label })) } : {}) })));
  const released = await releaseOrphans(cfg, tasks);
  if (!draining) released.push(...await wakeFactoryPm(cfg, released.map((line) => /^released: (\S+)/.exec(line)?.[1] ?? "").filter((id) => id && claimableUnder(prCapHeld(cfg), taskOf(tasks, id))), notify));
  // A PR whose run ended gets a review run (lib/team-templates/review) instead of a message to a gone session.
  const startReview = async (_task: Json, brief: string) => {
    const result = await runner.startPattern({ project: cfg.project, name: REVIEW_PATTERN, task: brief });
    if (result?.status !== 201 || result.body?.status !== "running") throw Error(result?.body?.detail || result?.body?.error || `${REVIEW_PATTERN} run did not start`);
    return String(result.body.id);
  };
  const lines = (await mergeSweep({ cwd: root, tasks, runOf: (id) => readRun(cfg, id), notify, startReview, factoryOn: () => factoryOn(cfg, env), ...(run ? { run } : {}) }))
    .filter((item) => item.action !== "skipped")
    .map((item) => `sweep: #${item.pr} ${item.action}${item.task ? ` (${item.task})` : ""}: ${item.detail}`);
  lines.unshift(...released);
  lines.push(...answered.map((item) => `${JOURNAL_PREFIX}auto-answered ${item.id}: ${item.answer}`));
  lines.push(...(await reconcileBoard({ cfg, root, runner, tasks, run: run ?? execRun, notify, alert, wake: !draining })).map((line) => `${JOURNAL_PREFIX}board: ${line}`));
  // Stall lines carry the journal prefix, so the runner logs each action (runner/schedules.ts).
  const stalls = await checkStalls({ cfg, tasks, owned: listOwned(cfg), pms: factoryPms(cfg).map(({ pm }) => pm), notify, rebrief: (address) => rebriefSession(cfg, address, runner, env), thresholdMs: stallMinutes(root) * 60_000 });
  lines.push(...stalls.map((line) => `${JOURNAL_PREFIX}${line}`));
  const idleLanes = draining ? [] : await wakeIdleLanes({ cfg, tasks, claimable: (task) => claimableUnder(prCapHeld(cfg), task), ...(prCapHeld(cfg) ? {} : { capEnd: prCapEnd(cfg) }), owned: listOwned(cfg), runs: listRuns(cfg), notify, rebrief: (address) => rebriefSession(cfg, address, runner, env), thresholdMs: stallMinutes(root) * 60_000 });
  lines.push(...idleLanes.map((line) => `${JOURNAL_PREFIX}${line}`));
  lines.push(...(await refreshFactoryDefinitions(cfg, runner, env, notify)).map((line) => `${JOURNAL_PREFIX}${line}`));
  lines.push(await patternTick({ cfg, pattern: "factory", task: `${FACTORY_TASK} Mission file: ${mission}.`, runner, env, limit: concurrencyLimits(env).factoryRuns, hold: () => startHold(cfg, env) }));
  return lines;
}

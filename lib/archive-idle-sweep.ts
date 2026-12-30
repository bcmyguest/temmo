/**
 * The daily idle archive sweep: the sidebar's Archive inactive rule (inactiveThreads in web/lib/thread-groups.ts) at
 * the archiveIdleDays period, run once a day per project by the runner's durable schedule (runner/main.mjs). The
 * result of each project's sweep is recorded in archive-idle-sweep.json (lib/archive-idle.ts), so a restart does not
 * run it twice and `temmo thread archive-idle --undo` restores exactly what it archived. One project's failure is
 * logged and the other projects still run.
 */
import { DAY_MS, SWEEP_GATE_MS, archiveIdleDays, archiveIdleSweepEnabled, readSweepState, writeSweepState, type ArchivedThread, type SweepClient, type SweepRecord } from "./archive-idle.ts";
import { inactiveThreads } from "../web/lib/thread-groups.ts";
import { listSessions } from "./sessions/registry.ts";
import { openTasks } from "./tasks.ts";
import { sendMessage } from "./messaging.ts";
import { threadClient } from "./thread-routes.ts";
import { loadProjects } from "./config.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- thread rows, session records and task rows are JSON
type Json = any;

export const ARCHIVE_IDLE_SCHEDULE = "archive-idle";
export const ARCHIVE_IDLE_STEP = "archive-idle.sweep";

/** Test seams; each defaults to the real bus client, session registry, task store and project-channel send. */
export type SweepDeps = {
  client?: (cfg: Json) => SweepClient;
  sessions?: (cfg: Json) => Json[];
  tasks?: (project: string) => Json[];
  send?: (cfg: Json, body: string) => Promise<void>;
  dryRun?: boolean;
};

/** The one summary line a sweep posts to the project channel after archiving something. */
export function sweepSummary(count: number, days: number): string {
  const threads = count === 1 ? "thread" : "threads";
  const day = days === 1 ? "day" : "days";
  return `archive-idle: archived ${count} ${threads} idle for ${days}+ ${day}; undo with temmo thread archive-idle --undo`;
}

/**
 * One project's sweep: the threads inactiveThreads leaves at days * DAY_MS, each archived, recorded with the stamp its
 * archive wrote so undo restores exactly these. The record is saved after every archive, so a sweep that dies halfway
 * stays undoable for what it already archived. A dry run reports without writing or posting. Returns null when the
 * period is 0 or the project was already swept within the day (a dry run ignores the day's gate).
 */
export async function sweepProject(cfg: Json, { env = process.env, now = Date.now(), deps = {} }: { env?: NodeJS.ProcessEnv; now?: number; deps?: SweepDeps } = {}): Promise<{ project: string; archived: ArchivedThread[]; dryRun: boolean } | null> {
  const days = archiveIdleDays(env);
  if (!days) return null;
  const state = readSweepState(env);
  const record = state[cfg.project];
  if (!deps.dryRun && record && now - Number(record.at) < SWEEP_GATE_MS) return null;
  const client = deps.client?.(cfg) || threadClient(cfg);
  const threads = await client.list(cfg.project, { archived: false });
  const sessions = deps.sessions?.(cfg) || listSessions(cfg);
  const tasks = deps.tasks?.(cfg.project) || openTasks(cfg.project, env).list();
  const idle = inactiveThreads(Array.isArray(threads) ? threads : [], Array.isArray(sessions) ? sessions : [], now, Array.isArray(tasks) ? tasks : [], days * DAY_MS);
  const archived: ArchivedThread[] = [];
  for (const thread of idle) {
    const item: ArchivedThread = { id: thread.id, title: thread.title || "", status: thread.status || "active", updatedAt: Number(thread.updatedAt) || 0 };
    if (!deps.dryRun) {
      const updated = await client.update(thread.id, { status: "archived" });
      // The stamp the archive wrote: undo restores a thread only while it still carries this one.
      item.updatedAt = Number(updated?.updatedAt) || now;
      archived.push(item);
      // Only this project's record: a whole-state write would put the sweep's start-of-run copy of the other
      // projects over records another writer moved during the sweep.
      writeSweepState({ [cfg.project]: { at: now, archived: [...archived] } }, env);
      continue;
    }
    archived.push(item);
  }
  if (!deps.dryRun) {
    if (!archived.length) {
      // An empty pass refreshes only the day's gate: the earlier list stays undoable, with the time it was archived.
      const prev = readSweepState(env)[cfg.project];
      const kept: ArchivedThread[] = prev && Array.isArray(prev.archived) ? prev.archived : [];
      const record: SweepRecord = { at: now, archived: kept };
      const listedAt = prev?.archivedAt ?? (kept.length ? Number(prev?.at) : undefined);
      if (listedAt !== undefined) record.archivedAt = listedAt;
      writeSweepState({ [cfg.project]: record }, env);
    } else {
      const summary = sweepSummary(archived.length, days);
      if (deps.send) await deps.send(cfg, summary);
      else await sendMessage(cfg, "all", summary);
    }
  }
  return { project: cfg.project, archived, dryRun: Boolean(deps.dryRun) };
}

/** Every enabled project's sweep; a project that throws is logged and the rest still run. */
export async function runIdleSweep({ env = process.env, log = () => {}, now = () => Date.now(), projects, deps = {} }: { env?: NodeJS.ProcessEnv; log?: (line: string) => void; now?: () => number; projects?: Json[]; deps?: SweepDeps } = {}): Promise<{ ran: boolean; swept: Array<{ project: string; archived: ArchivedThread[]; dryRun: boolean }> }> {
  if (!archiveIdleSweepEnabled(env)) return { ran: false, swept: [] };
  const list = projects || loadProjects(env, { host: "runner" });
  const swept: Array<{ project: string; archived: ArchivedThread[]; dryRun: boolean }> = [];
  for (const cfg of list) {
    try {
      const result = await sweepProject(cfg, { env, now: now(), deps });
      if (result) swept.push(result);
    } catch (error) {
      log(`${cfg.project}: archive-idle failed: ${(error as Error).message}`);
    }
  }
  return { ran: true, swept };
}

/** The durable scheduled workflow the runner registers: one checkpointed step over every project, not re-run after a cut. */
export function archiveIdleTick({ env = process.env, log = () => {}, projects }: { env?: NodeJS.ProcessEnv; log?: (line: string) => void; projects?: Json[] } = {}) {
  return async (scheduledTime: Date, actualTime: Date, wf: { step(name: string, fn: () => Promise<Json>, opts: { onCut: () => Json }): Promise<Json> }) => {
    const started = Date.now();
    const result = await wf.step(ARCHIVE_IDLE_STEP, () => runIdleSweep({ env, log, projects }), { onCut: () => ({ cut: "runner restarted during the sweep; not re-run" }) });
    log(`archive-idle: ${result.ran ? `${result.swept.length} project(s) swept` : "off"} in ${Date.now() - started} ms`);
    return { ...result, scheduledTime: scheduledTime.toISOString(), actualTime: actualTime.toISOString() };
  };
}

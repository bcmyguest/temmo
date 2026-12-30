/**
 * The daily idle archive sweep (docs/threads.md "Archive idle threads"): the sidebar's Archive inactive rule
 * (inactiveThreads in web/lib/thread-groups.ts) at a period of its own, run at most once a day per project by the
 * UI server. Off until defaults.json sets "archiveIdleSweep": true; "archiveIdleDays" (default 7, 0 turns it off)
 * is the period. The last sweep of each project is recorded in archive-idle-sweep.json under the state dir, so a
 * restart does not run it twice and `temmo thread archive-idle --undo` restores exactly what that sweep archived.
 */
import { join } from "node:path";
import { autoDefaults, stateDir } from "./config.ts";
import { readJson, writeJson } from "./store.ts";

// oxlint-disable-next-line typescript/no-explicit-any -- thread rows and session records are JSON
type Json = any;

/** The bus's /threads routes over one project (lib/thread-routes.ts threadClient), as the sweep and its undo use them. */
export type SweepClient = {
  list(project: string, options: { archived?: boolean }): Promise<Json>;
  update(id: string, fields: Json): Promise<Json>;
  get(id: string): Promise<Json>;
};

export const DAY_MS = 24 * 3_600_000;
/**
 * The once-a-day gate: a project swept within the last 23 hours is not swept again. A day minus an hour so a timer
 * firing a few milliseconds before 24 hours still runs the next day's sweep. Shared by the sweep and the CLI.
 */
export const SWEEP_GATE_MS = 23 * 3_600_000;
export const DEFAULT_ARCHIVE_IDLE_DAYS = 7;
const MAX_IDLE_DAYS = 365;

/** Days idle before a sweep archives a thread: defaults.json "archiveIdleDays", default 7; 0 turns the sweep off. */
export function archiveIdleDays(env: NodeJS.ProcessEnv = process.env): number {
  const raw = autoDefaults(env)?.archiveIdleDays;
  if (raw === null || raw === undefined) return DEFAULT_ARCHIVE_IDLE_DAYS;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 && value <= MAX_IDLE_DAYS ? value : DEFAULT_ARCHIVE_IDLE_DAYS;
}

/** Whether the daily sweep runs at all: defaults.json "archiveIdleSweep"; off until the operator has seen the dry run. */
export function archiveIdleSweepEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return autoDefaults(env)?.archiveIdleSweep === true;
}

/** One thread a sweep archived: its id, its title, the status it held before, and the stamp its archive wrote. */
export type ArchivedThread = { id: string; title: string; status: string; updatedAt: number };
/** One project's last sweep: when it ran and exactly which threads it archived. */
export type SweepRecord = { at: number; archived: ArchivedThread[] };
/** The recorded sweeps, keyed by project. */
export type SweepState = Record<string, SweepRecord>;

/** Where the sweep records live: archive-idle-sweep.json under the state dir, shared by the UI server and the CLI. */
export function archiveIdleStateFile(env: NodeJS.ProcessEnv = process.env): string {
  return join(stateDir(env), "archive-idle-sweep.json");
}

/** The recorded sweeps as {project: record}; a missing or unreadable file reads as none. */
export function readSweepState(env: NodeJS.ProcessEnv = process.env): SweepState {
  const value = readJson<SweepState>(archiveIdleStateFile(env));
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

/**
 * Writes sweep state to the state file, re-reading it first and merging: the runner and a CLI command can record
 * different projects' sweeps at once. A project set to undefined removes its record.
 */
export function writeSweepState(state: Partial<SweepState>, env: NodeJS.ProcessEnv = process.env): void {
  const merged: SweepState = { ...readSweepState(env) };
  for (const [project, record] of Object.entries(state)) {
    if (record === undefined) delete merged[project];
    else merged[project] = record;
  }
  writeJson(archiveIdleStateFile(env), merged);
}
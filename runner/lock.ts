// Single-instance lock: a pid file beside the workflow log, replaced only when its process is gone.
// A pid alone does not identify the holder: once reused it can name an unrelated process, so the file also
// records the holder's /proc start tick, and anything that is not one whole holder line is treated as stale.
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { processStart } from "../lib/process.ts";

const GUARD_WAIT_MS = 5_000;

const alive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid < 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

interface Holder {
  pid: number;
  // The /proc start tick written with the pid, or null where /proc was unavailable; a tick proves the pid is
  // still the holder's process, a null leaves the pid as the only identity.
  start: string | null;
}

/** The lock file's holder, or null when the file is absent or not one whole line this writer produces. */
const holder = (file: string): Holder | null => {
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const parsed = /^(\d+) (-|\d+)\n?$/.exec(raw);
  if (!parsed) return null;
  return { pid: Number(parsed[1]), start: parsed[2] === "-" ? null : parsed[2] };
};

/** Whether the recorded process is still the one that wrote the file: alive, and with an unchanged start tick. */
const holds = ({ pid, start }: Holder): boolean => {
  if (!alive(pid)) return false;
  if (start === null) return true;
  return processStart(pid) === start;
};

/** Takes the lock at file; throws while another live runner holds it. Resolves to a release function. */
export function acquireLock(file: string): () => void {
  // SQLite's file lock ends with its process, so a guard left by a crash never blocks the next start.
  const guard = new DatabaseSync(`${file}.guard`, { timeout: GUARD_WAIT_MS });
  const line = `${process.pid} ${processStart(process.pid) ?? "-"}\n`;
  try {
    guard.exec("BEGIN EXCLUSIVE");
    const current = holder(file);
    if (current && holds(current)) throw new Error(`another runner holds ${file} (pid ${current.pid})`);
    // The rename is atomic, so a reader never sees a half-written pid.
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, line, { mode: 0o600 });
    renameSync(tmp, file);
  } finally {
    guard.close();
  }
  // Release removes the lock only while the file is still this holder's; a replaced lock belongs to the next holder.
  return () => {
    try {
      if (readFileSync(file, "utf8") === line) rmSync(file, { force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  };
}

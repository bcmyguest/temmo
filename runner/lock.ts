// Single-instance lock: a pid file beside the workflow log, replaced only when its process is gone.
// <file>.start names the same pid with its /proc start tick, so a reused pid is told from the holder.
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

const read = (file: string): string => {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
};

/** The live process that holds the lock, or 0. A pid without its newline was cut off mid-write and names nobody. */
const holder = (file: string): number => {
  const pid = Number(/^(\d+)\n$/.exec(read(file))?.[1] ?? 0);
  if (!alive(pid)) return 0;
  // A runner from before the start file wrote only its pid, which then stays the only identity.
  const [of, start] = read(`${file}.start`).trim().split(" ");
  const now = processStart(pid);
  return Number(of) === pid && start && now && start !== now ? 0 : pid;
};

// Renamed into place, so a crash never leaves half a line.
const replace = (file: string, text: string) => {
  writeFileSync(`${file}.tmp`, text, { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
};

/** Takes the lock at file; throws while another live runner holds it. Resolves to a release function. */
export function acquireLock(file: string): () => void {
  // SQLite's file lock ends with its process, so a guard left by a crash never blocks the next start.
  const guard = new DatabaseSync(`${file}.guard`, { timeout: GUARD_WAIT_MS });
  try {
    guard.exec("BEGIN EXCLUSIVE");
    const pid = holder(file);
    if (pid) throw new Error(`another runner holds ${file} (pid ${pid})`);
    replace(`${file}.start`, `${process.pid} ${processStart(process.pid) ?? ""}\n`);
    replace(file, `${process.pid}\n`);
  } finally {
    guard.close();
  }
  return () => {
    // A lock that names another process belongs to the next holder.
    if (read(file) !== `${process.pid}\n`) return;
    rmSync(file, { force: true });
    rmSync(`${file}.start`, { force: true });
  };
}
